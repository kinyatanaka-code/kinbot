// 新卒媒体ごとの「掲載企業の一覧」の読み取り（2026-11-30 福井さん。106媒体。決まりは server/mcmediacollect.js の冒頭）。
//   媒体ごとに1つのかたまり（ADAPTERS["<id>"]）。id は server/mcmediacatalog.js と同じ。kind: "list"＝読める／"none"＝読めない（reason に理由）。
//   すべての取得は ctx（server/mcmediafetch.js）を通す（robots.txt と間隔を守るため。ここで fetch や http を直接使わない）
import { stripTags, prefOf, PREFS, StopNow } from "./mcmediafetch.js";
import { knownFirst } from "./mcmediaknown.js";
import { mailsIn, orgDomains } from "./mcmnid.js";
import { MYNAVI_SEED_B64 } from "./mcmediaseed.js";
import zlib from "node:zlib";

export const ADAPTERS = {};
// 採用人数の控え（server/mchires.js の mc_hires_page。2026-12-16 オーナー「お金を使わず採用人数を100%に」）。
//   ここで開いた企業ページ（マイナビの会社概要・ワンキャリアの募集コース）に載っている採用人数を残し、夜の従業員数・採用人数の調べ（mcsize.js）が
//   同じページを読み直さないようにする。通信は増えない（読んだ HTML を使うだけ）。待たずに書く（掲載調べを遅らせない）・失敗しても掲載調べは止めない
function stashHires(url, html, { corp = "", src = "", mynavi = false } = {}) {
  Promise.all([import("./mchires.js"), mynavi ? import("./mcsize.js") : null])
    .then(([h, z]) => h.stashFromHtml(url, html, { corp, src, facts: z ? z.mynaviFacts : null }))
    .catch(() => {});
}

// ==== job-mynavi ====
ADAPTERS["job-mynavi"] = (() => {
  // マイナビ：robots.txt の「User-agent: *」は Crawl-delay: 120（2分に1回）と Disallow: /*?（? の付く URL はすべて禁止）。
  //   社名の入った検索結果・企業一覧は全部 ? 付きの URL なので使えない。使えるのは robots.txt に載っている卒年別のサイトマップ
  //   sitemap_2028_corp.xml（2026-11 実測 19,771社）と sitemap_2027_corp.xml（32,341社）で、両方合わせて 33,674社。
  //   サイトマップには corpID しか無く、社名は会社概要 /{卒年}/pc/search/corp{id}/outline.html を1社1ページ開かないと分からない。
  //   Crawl-delay を守って全社を開くと1周 約47日かかるので、こうする：
  //   - サイトマップに載っている＝いま掲載中。社名は「前に読んだもの（ctx.known）」→「種（server/mcmediaseed.js）」の順に引き、開かない。
  //     種は saiyo_tantousha_poc で 2026-08〜10 に集めた corpID→社名（約3万社。corpID は卒年をまたいで変わらないことを確かめている）
  //   - どちらにも無い新しい会社だけ会社概要を開く。1回に開くのは NEW_PER_RUN 社まで（2分×360＝12時間。ほかの媒体を待たせすぎない）。
  //     残りは次の回に回す（毎日読み直すので、新しく載った会社は数日で追いつく）

  const B = "https://job.mynavi.jp";
  const NEW_PER_RUN = Number(process.env.MCMEDIA_MYNAVI_NEW ?? 360);   // 手元の通し試験では 0 にして開かずに済ませる
  const FILL_PER_RUN = Number(process.env.MCMEDIA_MYNAVI_FILL ?? 90);   // 同名の会社を見分けるために開き直す会社の、1回の上限（2分×90＝3時間。採用人数の読み取りと枠を分け合うので大きくしない）
  let _seed = null;
  function seed() {
    if (_seed) return _seed;
    try { _seed = new Map(Object.entries(JSON.parse(zlib.gunzipSync(Buffer.from(MYNAVI_SEED_B64, "base64")).toString("utf8")))); }
    catch { _seed = new Map(); }
    return _seed;
  }

  // 会社概要の本文から代表電話を取る（「電話番号（人事課）」や全角数字の書き方もある）
  function phoneOf(t) {
    const raw = (t.match(/電話番号[^0-9０-９]{0,8}([0-9０-９][0-9０-９\-‐－―ー()（） ]{8,21})/) || [])[1] || "";
    const d = raw.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[^\d]/g, "");
    return /^0\d{9,10}$/.test(d) ? d : "";
  }

  // 会社概要の本文から、会社を見分ける手がかり（本社の都道府県・代表電話・問合せ先のメールのドメイン）を取る
  //   本社が「東京都、愛知県」のように並んでいれば全部残す（比べる側が1つずつに分ける）
  function factsOf(html) {
    const t = stripTags(html), k = t.indexOf("本社"), near = k >= 0 ? t.slice(k, k + 120) : "";
    const list = (near.match(new RegExp(`^本社[\\s:：]*((?:(?:${PREFS.join("|")})[、,，・／/\\s]*)+)`)) || [])[1] || "";
    const pref = list ? [...new Set(list.split(/[、,，・／/\s]+/).filter(Boolean))].slice(0, 5).join("、") : prefOf(near);
    const mails = mailsIn((t.match(/(?:問合せ先|問い合わせ先|問合わせ先|連絡先)[\s\S]{0,600}/g) || []).join(" "));
    return { pref, phone: phoneOf(t), web: orgDomains(mails)[0] || "" };
  }

  return {
    factsOf, lane: "slow", id: "job-mynavi", kind: "list",
    how: "28卒・27卒のサイトマップ（企業番号）に載っている会社を掲載中とみなす。社名は前に読んだもの・過去に集めた約3万社の一覧から引き、新しい会社だけ会社概要を開く（robots の2分に1回を守り、1回360社まで）",
    expect: 30000, delayMs: 2000, everyDays: 1,
    async *list(ctx) {
      const ids = { 28: new Set(), 27: new Set() };
      for (const gy of [28, 27]) {
        for await (const loc of ctx.sitemap(`${B}/sitemap_20${gy}_corp.xml`)) { const m = loc.match(/\/corp(\d+)\/outline\.html/); if (m) ids[gy].add(m[1]); }
      }
      ctx.log(`マイナビ：サイトマップに 28卒 ${ids[28].size}社・27卒 ${ids[27].size}社`);
      const all = [...new Set([...ids[28], ...ids[27]])];
      const gradOf = (id) => [ids[28].has(id) ? "28卒" : "", ids[27].has(id) ? "27卒" : ""].filter(Boolean).join("・");
      const urlOf = (id) => `${B}/${ids[28].has(id) ? 28 : 27}/pc/search/corp${id}/outline.html`;
      const S = seed(); const unknown = [];
      for (const id of all) {
        const k = await ctx.known(id); const sd = S.get(id);
        if (k && k.name) yield { ...k, key: id, url: urlOf(id), grad: gradOf(id) };
        else if (sd && sd[0]) yield { name: sd[0].replace(/[【\[].*?[】\]]/g, "").replace(/\s*(PICK UP|NEW)\s*$/i, "").trim(), key: id, url: urlOf(id), pref: sd[1] || "", phone: sd[2] || "", grad: gradOf(id) };
        else unknown.push(id);
      }
      ctx.log(`マイナビ：社名の分からない新しい会社 ${unknown.length}社（今回 ${Math.min(unknown.length, NEW_PER_RUN)}社を開く）`);
      ctx.pending = Math.max(0, unknown.length - NEW_PER_RUN);   // 次の回に回した社数
      //   社名の分からない会社の数（2026-12-14 福井さん）。この数が0になるまでは、一覧に載っていないリードも「掲載なし」と言い切れない
      //   （名前の分からない会社がそのリードかもしれない）。開いて社名が分かり、表に入った会社だけ減らす（mc_media_runs.unknown に残る）
      ctx.unknown = (ctx.unknown || 0) + unknown.length;
      //   その回で社名が分かった数・消えていた数（2026-12-14 福井さん「社名の分かった数と残り」を毎晩の記録 mc_media_runs.names に残す）
      ctx.names = { start: unknown.length, named: 0, gone: 0 };
      //   先に、かけるリストの会社と同名で所在地が空の企業ページを開いて埋める（server/mcmedia.js mynaviFillTargets。2026-12-25 オーナー）。
      //   社名読みの前に置くのは、社名の分からない会社が多く残る夜は社名読みだけで夜の窓が終わり、後ろに置くと一度も順番が来ないため（1回の上限があり、埋まった会社は60日選ばれないので、社名読みを止め続けることはない）
      //   選べない・保存できないときも、社名の一覧の読み取りは失敗にしない（次の夜にまた選ぶ）。夜の窓が閉じた合図（StopNow）は上へ渡して止まる
      const on = new Set(all);
      const fill = !ctx.fillTargets || FILL_PER_RUN <= 0 ? [] : (await ctx.fillTargets(FILL_PER_RUN).catch((e) => { ctx.log(`マイナビ：同名の会社を選べませんでした（${String(e.message || e).slice(0, 120)}）`); return []; })).filter((id) => on.has(id));
      if (fill.length) ctx.log(`マイナビ：同名の会社を見分けるため、所在地の空の企業ページを ${fill.length}社 開きます`);
      if (ctx.fillTargets) { ctx.names.fill = fill.length; ctx.names.filled = 0; }
      for (const id of fill) {
        const url = urlOf(id); let res;
        try { res = await ctx.get(url); } catch (e) { if (e instanceof StopNow) throw e; ctx.log(`マイナビ：所在地を読めませんでした（${String(e.message || e).slice(0, 120)}）`); continue; }
        const html = res.status === 200 ? res.text : "";
        if (!html && res.status !== 404 && res.status !== 410) continue;   // 読めなかっただけの会社は、次の夜にもう一度
        const f = html ? factsOf(html) : { pref: "", phone: "", web: "" };
        if (html) stashHires(url, html, { corp: id, src: "マイナビ（新卒媒体の掲載調べで読んだ会社概要）", mynavi: true });
        await ctx.fillSave(id, f).catch((e) => ctx.log(`マイナビ：所在地を保存できませんでした（${String(e.message || e).slice(0, 120)}）`));
        if (f.pref || f.phone) ctx.names.filled++;
      }
      for (const id of unknown.slice(0, NEW_PER_RUN)) {
        const url = urlOf(id); const res = await ctx.get(url);
        //   ページが無い（404・410・「ページが見つかりません」）会社は、サイトマップに残っていても載っていない。社名の分からない会社の数から外す
        //   （外さないと、消えた企業番号のせいで数がいつまでも0にならず、「掲載なし」が決まらないため。読めなかっただけの会社は外さない）
        if (res.status === 404 || res.status === 410) { ctx.unknown--; ctx.names.gone++; continue; }
        const html = res.status === 200 ? res.text : ""; if (!html) continue;
        stashHires(url, html, { corp: id, src: "マイナビ（新卒媒体の掲載調べで読んだ会社概要）", mynavi: true });
        // h1 の末尾に「NEW」の札や【】の飾りが付くことがあるので外す
        const name = stripTags((html.match(/<h1[^>]*>([\s\S]{0,300}?)<\/h1>/) || [])[1] || "").replace(/\s*NEW\s*$/i, "").replace(/[【\[].*?[】\]]/g, "").trim();
        if (/ページが見つかりません/.test(name)) { ctx.unknown--; ctx.names.gone++; continue; }
        if (!name || /メンテナンス/.test(name)) continue;
        yield { name, url, key: id, ...factsOf(html), grad: gradOf(id) };
        ctx.unknown--; ctx.names.named++;   // 次の会社を求められた＝受け取った側が書き終えた（途中で止めたときは、ここまで来ないので減らさない）
      }
    },
  };
})();

// ==== job-rikunabi ====
ADAPTERS["job-rikunabi"] = (() => {
  // リクナビ：robots.txt が公開する SitemapIndex_companyjobs.xml の子サイトマップ（4本）に、掲載企業の /company_jobs/{id}/ が全社分ある
  //   （4本とも同じ顔ぶれで、2026-11 実測 6,336社）。社名の入った一覧ページはカーソル送りで外から辿れないため、1社1ページ開く。
  //   企業ページは Next.js の SSR で、__NEXT_DATA__ の props.pageProps.data に employerName と companyOverview
  //   （companyNameDetail＝正式社名・address・phoneNumber・corporateWebsite）が素の HTTP で載る。
  //   卒年は企業ページに出ない（求人カードに卒年の項目が無い）ので空にする。全部開くと約6,300ページ・3.5時間かかるので、前に読んだ会社は開かず、新しい会社だけ1回2,000社（約70分）まで開く（known.js）

  const B = "https://job.rikunabi.com";
  return {
    id: "job-rikunabi", kind: "list", how: "サイトマップの企業ページ（company_jobs）に載っている会社を掲載中とみなす。新しい会社だけ開き、埋め込み JSON から社名・住所・電話・公式サイトを取る（1回2,000社まで）",
    expect: 6300, delayMs: 2000, everyDays: 1,
    async *list(ctx) {
      const ids = new Set();
      for await (const loc of ctx.sitemap(B + "/SitemapIndex_companyjobs.xml")) { const m = loc.match(/\/company_jobs\/(\d+)\//); if (m) ids.add(m[1]); }
      ctx.log(`リクナビ：サイトマップに ${ids.size}社`);
      yield* knownFirst(ctx, [...ids], { limit: 2000, label: "リクナビ：", open: async (id) => {
        const url = `${B}/company_jobs/${id}/`;
        const html = await ctx.getText(url);
        const nd = html && html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
        let d = null; try { d = nd ? JSON.parse(nd[1]).props.pageProps.data : null; } catch {}
        if (!d || !d.employerName) return null;
        const ov = d.companyOverview || {};
        return { name: ov.companyNameDetail || d.employerName, url, pref: prefOf(ov.address), phone: ov.phoneNumber || "", web: ov.corporateWebsite || "" };
      } });
    },
  };
})();

// ==== job-career-tasu ====
ADAPTERS["job-career-tasu"] = (() => {
  // キャリタス就活：企業検索の結果一覧 /condition-search/result/?p=N は素の HTML（SSR）で、1面40社・条件なしで全掲載（2026-11 実測 28,483社）。
  //   ただし条件なしの一覧は約680面（約2.7万社）より先がカードの無い面になり、全社は読めない（2026-10 も 682面で打ち止め）。
  //   そこで「本社エリア」（honAreaCd）の8つに分けて読む。いちばん多い関東でも 12,756社＝319面で、打ち止めに届かない。
  //   カードに社名・本社の都道府県が載るので、企業ページは開かない。robots は /corp/*/entry/ と ?cv= を禁止しているだけで、一覧は許可。
  //   1面が 1〜1.7MB と重く、約720面読むので、エリアと面番号で続きの印を付ける

  const B = "https://job.career-tasu.jp";
  const AREAS = ["01-北海道・東北", "02-関東", "03-甲信越北陸", "04-東海・中部", "05-近畿", "06-中国", "07-四国", "08-九州・沖縄"];

  // 一覧1面のカードを読む（カードの頭は <li><a class="c_panelLink..." href="/corp/{8桁}/...">）
  function parse(html) {
    const out = [];
    const re = /<li><a class="c_panelLink[^"]*" href="(\/corp\/(\d{8})\/[^"]*)"/g;
    const heads = [...html.matchAll(re)];
    for (let i = 0; i < heads.length; i++) {
      const seg = html.slice(heads[i].index, i + 1 < heads.length ? heads[i + 1].index : heads[i].index + 20000);
      const name = stripTags((seg.match(/<h2 class="c_panelCompanyInfoMain__ttl">([\s\S]*?)<\/h2>/) || [])[1] || "");
      const pref = prefOf(stripTags((seg.match(/<p class="c_panelCompanyInfoMain__txt"><span>([\s\S]*?)<\/span>/) || [])[1] || ""));
      out.push({ id: heads[i][2], path: heads[i][1], name, pref });
    }
    const total = +((stripTags(html).match(/\d+\s*-\s*\d+\s*\/\s*([\d,]+)\s*社/) || [])[1] || "0").replace(/,/g, "");
    return { out, total };
  }

  return {
    id: "job-career-tasu", kind: "list", how: "企業検索の結果一覧（40社/面）を本社エリア8つに分けて全面読む（一覧に社名・本社県あり、企業ページは開かない）",
    expect: 28000, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      // 続きの印は「エリアの番号:読み終えた面」
      const [ra, rp] = (ctx.resume || "").split(":").map((x) => parseInt(x, 10));
      for (let a = Number.isFinite(ra) ? ra : 0; a < AREAS.length; a++) {
        const q = `${B}/condition-search/result/?honAreaCd=${encodeURIComponent(AREAS[a])}`;
        let pages = Infinity;
        for (let p = (a === ra && rp > 0) ? rp + 1 : 1; p <= pages; p++) {
          const html = await ctx.getText(q + `&p=${p}`); if (!html) break;
          const { out, total } = parse(html);
          if (total) pages = Math.ceil(total / 40);
          if (p === 1) ctx.log(`キャリタス：${AREAS[a]} ${total}社（${pages}面）`);
          if (!out.length) { ctx.log(`キャリタス：${AREAS[a]} ${p}面でカードが無いので次のエリアへ`); break; }
          for (const c of out) if (c.name) yield { name: c.name, url: B + c.path, key: c.id, pref: c.pref, grad: "28卒" };
          await ctx.checkpoint(`${a}:${p}`);
        }
      }
    },
  };
})();

// ==== gakujo ====
ADAPTERS["gakujo"] = (() => {
  // あさがくナビ：robots.txt に載っているサイトマップ（recruit_sitemap.xml）に、掲載企業の baseinfo/{id}/ が全社分ある（2026-10 実測 約1,500社）。
  //   社名と本社所在地は各社の baseinfo ページから読む（電話は媒体に載っていない）

  const B = "https://www.gakujo.ne.jp/campus";
  return {
    id: "gakujo", kind: "list", how: "サイトマップの企業ページ（baseinfo）を全部読む", expect: 1400, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const ids = new Set();
      for await (const loc of ctx.sitemap(B + "/recruit_sitemap.xml")) { const m = loc.match(/company\/baseinfo\/(\d+)\//); if (m) ids.add(m[1]); }
      ctx.log(`あさがくナビ：サイトマップに ${ids.size}社`);
      for (const id of ids) {
        const url = `${B}/company/baseinfo/${id}/`;
        const html = await ctx.getText(url); if (!html) continue;
        const title = stripTags((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "");
        if (!title || /ページが見つかりません/.test(title)) continue;
        const name = title.replace(/の新卒採用[\s\S]*$/, "").replace(/[|｜][\s\S]*$/, "").trim();
        const text = stripTags(html); const i = text.indexOf("本社所在地");
        yield { name, url, key: id, pref: i >= 0 ? prefOf(text.slice(i, i + 80)) : "" };
      }
    },
  };
})();

// ==== onecareer ====
ADAPTERS["onecareer"] = (() => {
  // ONE CAREER：大半の企業ページは学生の体験談・クチコミ（掲載ではない）なので使わない。企業が自分で出している
  //   「募集コース」（/companies/{id}/recruitment_courses）だけを新卒の掲載とみなす。その一覧は robots.txt から辿れるサイトマップ索引の
  //   companies_v2/recruitment_courses/recruitment_courses.xml.gz にある（2026-11 実測 1,088社）。
  //   本選考・インターンなどのイベント一覧（/events/...）は JS で後から描く作りで、外から社名が読めない。
  //   社名は各ページの JSON-LD（about.name＝媒体の表示名。ブランド名のことがある）、公式サイトは about.sameAs、本社は「本社：○○」、
  //   卒年は募集コースの「28卒」などの札から取る。1社1ページ（約1,100ページ）なので id の順に読み続きの印を付ける

  const B = "https://www.onecareer.jp";
  return {
    id: "onecareer", kind: "list", how: "企業が出す「募集コース」ページの一覧（サイトマップ）を読み、各ページから社名・本社・公式サイト・卒年を取る",
    expect: 1050, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const ids = new Set();
      for await (const loc of ctx.sitemap(B + "/sitemaps/companies_v2/recruitment_courses/recruitment_courses.xml.gz")) {
        const m = loc.match(/\/companies\/(\d+)\/recruitment_courses/); if (m) ids.add(+m[1]);
      }
      const after = +ctx.resume || 0;
      const todo = [...ids].sort((a, b) => a - b).filter((x) => x > after);
      ctx.log(`ONE CAREER：募集コースのある企業 ${ids.size}社（このたび読む ${todo.length}社）`);
      let i = 0;
      for (const id of todo) {
        const url = `${B}/companies/${id}/recruitment_courses`;
        const html = await ctx.getText(url);
        if (html) {
          stashHires(url, html, { src: "ワンキャリア（新卒媒体の掲載調べで読んだ募集コース）" });
          let org = null;
          for (const m of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
            try { const j = JSON.parse(m[1]); if (j && j.about && j.about["@type"] === "Organization") org = j.about; } catch {}
          }
          const text = stripTags(html);
          const name = (org && org.name) || stripTags((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "").replace(/の募集コース一覧[\s\S]*$/, "");
          const i2 = text.indexOf("本社：");
          // 募集コースの札（「28卒 正社員」など）にある卒年を集める。おすすめ欄の他社イベントの文は拾わないよう「募集コース一覧」より後だけ見る
          const k = text.lastIndexOf("募集コース一覧");
          const grads = [...new Set([...(k >= 0 ? text.slice(k, k + 6000) : "").matchAll(/(?:^|\s)(2\d)卒(?=\s)/g)].map((m) => m[1] + "卒"))].sort().reverse();
          const web = org && typeof org.sameAs === "string" && /^https?:/.test(org.sameAs) ? org.sameAs : "";
          if (name) yield { name, url, key: String(id), pref: i2 >= 0 ? prefOf(text.slice(i2, i2 + 12)) : "", web, grad: grads.join("・") };
        }
        if (++i % 50 === 0) await ctx.checkpoint(String(id));
      }
    },
  };
})();

// ==== wantedly ====
ADAPTERS["wantedly"] = (() => {
  // Wantedly：募集の大半は中途・インターン・副業なので、サイト自身の「新卒の募集」一覧（/projects/list/newgrad＝募集の種類が新卒）だけを使う。
  //   一覧は Next.js の SSR で、__NEXT_DATA__ の Apollo の中身に 1面10件の募集（JobPost）と会社名・会社の slug が載る（2026-11 実測 24,846件）。
  //   ただし1つの一覧は100面（1,000件）までしか出ない（101面は 404）。そこで「地域」×「職種」に分けて1,000件以下にしてから読む：
  //   地域ごとの新卒一覧 → 1,000件を超えたら職種の大分類 → まだ超えたら小分類（それでも超える分は100面で打ち切り、取りこぼしになる）。
  //   並びは「おすすめ順」で面をまたいで入れ替わることがあり、地域・職種の無い募集も拾えないので、全件ではなく「ほぼ全件」になる。
  //   新卒の募集を出した会社でも、募集が古いまま残っていることがある（掲載日は一覧に出ない）。社名は Wantedly に登録した会社名
  const B = "https://www.wantedly.com/projects/list";
  const AREAS = ["tohoku", "kanto", "hokuriku", "tokai", "kinki", "chugoku", "kyushu"];   // 北海道・東北／関東／北陸・甲信越／東海／近畿／中国・四国／九州・沖縄
  const OCC = {
    jp__engineering: ["jp__mobile_engineer", "jp__web_engineer", "jp__infra_engineer", "jp__systems_engineer", "jp__qa_engineer", "jp__data_scientist"],
    jp__design_and_art: ["jp__ui_ux_designer", "jp__graphic_designer", "jp__art_director", "jp__creative_director", "jp__photographer", "jp__video_creator", "jp__illustrator"],
    jp__pm_and_web_direction: ["jp__product_manager", "jp__project_manager", "jp__web_director"],
    jp__editing_and_writing: ["jp__writer", "jp__copywriter", "jp__editor", "jp__translator"],
    jp__marketing: ["jp__web_marketing", "jp__public_relations"],
    jp__sales: ["jp__corporate_sales", "jp__private_sales", "jp__business_development"],
    jp__customer_success_and_support: ["jp__customer_success", "jp__customer_support"],
    jp__corporate: ["jp__human_resources", "jp__finance", "jp__legal_affairs", "jp__corporate_planning", "jp__secretary", "jp__admin_staff"],
    jp__consulting: ["jp__business_consultant", "jp__hr_consultant", "jp__it_consultant", "jp__marketing_consultant", "jp__career_consultant"],
    jp__medical: ["jp__physician", "jp__dentist", "jp__nurse", "jp__pharmacist"],
    jp__others: [],
  };
  const CAP = 1000;

  // 一覧1面から「全件数」と「募集した会社」を読む
  function parse(html) {
    const m = html && html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/); if (!m) return null;
    let d; try { d = JSON.parse(m[1]); } catch { return null; }
    let res = null; const state = {};
    (function walk(o) {
      if (!o || typeof o !== "object") return;
      for (const k of Object.keys(o)) {
        if (k.startsWith("searchedJobPostsUsingOffset(")) res = o[k];
        if (k.startsWith("JobPost:")) state[k] = o[k];
        walk(o[k]);
      }
    })(d);
    if (!res) return null;
    const items = [];
    for (const jp of res.jobPosts || []) {
      const c = (state[jp?.jobPost?.__ref] || {}).company;
      if (c && c.name && c.slug) items.push({ name: c.name, slug: c.slug });
    }
    return { total: res.totalCount || 0, items };
  }

  return {
    id: "wantedly", kind: "list",
    how: "「新卒の募集」一覧を地域×職種に分けて読む（1つの一覧は1,000件まで）。募集を出した会社の名前と Wantedly の会社ページ",
    expect: 800,   // 2026-11-30 の通し試験で実測 822社（7000 は見積もり違い）
    delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      // 読む一覧を作る：地域だけ → 職種の大分類 → 小分類の順に、1,000件以下になるまで分ける。続きの印は「一覧の道:読み終えた面」
      const [rPath, rPage] = (ctx.resume || "").split("|");
      let skipping = !!rPath;
      async function* read(path, first) {
        let total = first.total;
        const pages = Math.min(100, Math.ceil(total / 10));
        let p = 1;
        if (skipping) { if (path !== rPath) return; skipping = false; p = (+rPage || 0) + 1; }
        for (; p <= pages; p++) {
          const r = p === 1 ? first : parse(await ctx.getText(`${B}/${path}?page=${p}`));
          if (!r || !r.items.length) break;
          for (const it of r.items) yield { name: it.name, url: `https://www.wantedly.com/companies/${it.slug}`, key: it.slug, grad: "" };
          await ctx.checkpoint(`${path}|${p}`);
        }
      }
      // 続きから読むときは、印の一覧に着くまで件数を数えるためのページだけ開く（中身は読まない）
      for (const area of AREAS) {
        const base = `newgrad/${area}`;
        const a = parse(await ctx.getText(`${B}/${base}`)); if (!a) continue;
        ctx.log(`Wantedly：新卒×${area} ${a.total}件`);
        if (a.total <= CAP) { yield* read(base, a); continue; }
        for (const [root, subs] of Object.entries(OCC)) {
          const rp = `${root}/newgrad/${area}`;
          const r = parse(await ctx.getText(`${B}/${rp}`)); if (!r || !r.total) continue;
          if (r.total <= CAP || !subs.length) { if (r.total > CAP) ctx.log(`Wantedly：${rp} ${r.total}件は1,000件で打ち切り`); yield* read(rp, r); continue; }
          for (const sub of subs) {
            const sp = `${root}/${sub}/newgrad/${area}`;
            const s = parse(await ctx.getText(`${B}/${sp}`)); if (!s || !s.total) continue;
            if (s.total > CAP) ctx.log(`Wantedly：${sp} ${s.total}件は1,000件で打ち切り`);
            yield* read(sp, s);
          }
        }
      }
    },
  };
})();

// ==== bunnabi ====
ADAPTERS["bunnabi"] = (() => {
  // ブンナビ（文化放送就職ナビ）：卒年ごとのサイト（/2028/・/2027/）の「企業を探す」結果 sh_result.php?page=N が素の HTML（Shift_JIS）で、
  //   条件なしで全社が1面40社で並ぶ（2026-11 実測 2028 は 8,560社・214面）。ただしこの中には東洋経済のデータだけ載せた会社
  //   （リンク先が cn_data.php＝企業データ）も混ざる。新卒の採用情報を出している会社はリンク先が cn_recruit.php（採用情報）になるので、
  //   そちらだけを掲載とみなす。掲載社は先頭に並び（2028 実測：1面目 21社・2面目 25社、5・10・15・20・30面目以降は 0社）、
  //   後ろ200面あまりはデータだけの会社なので、掲載社の無い面が3面続いたらその年度は読み終える。社名は一覧の span.name。
  //   robots は 2017〜2026 年版のフォルダを禁止しているが、2027・2028 は許可

  const B = "https://bunnabi.jp";
  return {
    id: "bunnabi", kind: "list", how: "2028・2027 の企業検索の結果一覧（40社/面）を先頭から読み、採用情報（cn_recruit）へつながる会社だけ取る（掲載社の無い面が3面続いたら終わり）",
    expect: 190, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (const gy of ["2028", "2027"]) {
        let pages = Infinity, empty = 0;
        for (let p = 1; p <= pages; p++) {
          const html = await ctx.getText(`${B}/${gy}/sh_result.php?page=${p}`); if (!html) break;
          const total = +((stripTags(html).match(/該当企業\s*([\d,]+)\s*社中/) || [])[1] || "0").replace(/,/g, "");
          if (total) pages = Math.ceil(total / 40);
          if (p === 1) ctx.log(`ブンナビ${gy}：${total}社（${pages}面）`);
          const cards = [...html.matchAll(/<a href="(cn_(recruit|data)\.php\?ccd2=(\d+))"[^>]*>\s*<span class="name">([\s\S]*?)<\/span>/g)];
          if (!cards.length) break;
          if (!cards.some((m) => m[2] === "recruit")) { if (++empty >= 3) break; continue; }
          empty = 0;
          for (const m of cards) {
            if (m[2] !== "recruit") continue;
            yield { name: stripTags(m[4]), url: `${B}/${gy}/${m[1]}`, key: m[3], grad: gy.slice(2) + "卒" };
          }
        }
      }
    },
  };
})();

// ==== type-shukatsu ====
ADAPTERS["type-shukatsu"] = (() => {
  // type就活：媒体一覧の shukatsu.type.jp は名前が引けない（DNS に無い）。いまのサイトは typeshukatsu.jp（2026-11 確認、運営キャリアデザインセンター）。
  //   企業一覧 /company/?page=N が素の HTML で1面20社（2026-11 実測 78社・4面）。カードの data-item-id と dt.card-head-title に社名がある。
  //   掲載している卒年は一覧に出ないので空にする。robots は全部許可

  const B = "https://typeshukatsu.jp";
  return {
    id: "type-shukatsu", kind: "list", how: "企業一覧（/company/?page=N、20社/面）を全面読む",
    expect: 78, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let pages = Infinity;
      for (let p = 1; p <= pages; p++) {
        const html = await ctx.getText(`${B}/company/?page=${p}`); if (!html) break;
        const total = +((stripTags(html).match(/([\d,]+)件中/) || [])[1] || "0").replace(/,/g, "");
        if (total) pages = Math.ceil(total / 20);
        const heads = [...html.matchAll(/data-item-id="(\d+)" data-item-type="company"/g)];
        if (!heads.length) break;
        for (let i = 0; i < heads.length; i++) {
          const seg = html.slice(heads[i].index, i + 1 < heads.length ? heads[i + 1].index : heads[i].index + 8000);
          const name = stripTags((seg.match(/<dt class="card-head-title">([\s\S]*?)<\/dt>/) || [])[1] || "");
          if (name) yield { name, url: `${B}/company/${heads[i][1]}`, key: heads[i][1] };
        }
      }
    },
  };
})();

// ==== diamond-shukatsu ====
ADAPTERS["diamond-shukatsu"] = (() => {
  // ダイヤモンド就活ナビ：画面（www.shukatsu.jp）は jQuery で後から描く作りで、HTML には社名が無い。画面自身が呼んでいる公開 API
  //   admin.shukatsu.jp/api/v1/companies（ログイン不要・robots は全部許可）に、卒年度（contract_term_id：2027＝7・2028＝8）ごとの
  //   企業が per_page・page で並ぶ（2026-11 実測 全3,817社＝データベースの全社）。この中にはその年度の契約が無い会社・非公開の会社も混ざるので、
  //   「その年度の契約がある（contract.contract_term_id が一致し is_in_use）かつ is_visible・is_public」の会社だけを掲載とみなす。
  //   2026-11 実測：28卒 112社・27卒 123社、重なりを除いて 143社（16面・計 約40MB を読む）。
  //   API の1件には社名・本社の都道府県名が入っている（社内向けの項目も返ってくるが、使うのは社名・本社・会社番号だけ）
  const API = "https://admin.shukatsu.jp/api/v1/companies";
  const TERMS = [[8, "28卒"], [7, "27卒"]];

  return {
    // 読めることは確かめたが、この API はログイン無しで審査の差し戻し理由や代理店の連絡先など社内向けの項目まで返す。
    //   相手が意図せず出している情報まで毎週取りに行くのは避ける（2026-11-30。使うなら運営に確かめてから list に戻す）
    id: "diamond-shukatsu", kind: "none", reason: "画面が使う公開 API で読めるが、社内向けの項目（審査の差し戻し理由・代理店の連絡先など）まで返すため使わない", how: "画面が呼ぶ公開 API（companies）を卒年度ごとに500社/面で読み、その年度に契約して公開中の会社だけ取る",
    expect: 140, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (const [term, grad] of TERMS) {
        let pages = Infinity, n = 0;
        for (let p = 1; p <= pages; p++) {
          const j = await ctx.getJson(`${API}?contract_term_id=${term}&partner_id=0&per_page=500&page=${p}`);
          if (!j || !Array.isArray(j.data) || !j.data.length) break;
          pages = (j.pagination && j.pagination.totalPages) || pages;
          for (const c of j.data) {
            const ct = c.contract;
            if (!ct || ct.contract_term_id !== term || !ct.is_in_use || !c.is_visible || !c.is_public || !c.company_name) continue;
            n++;
            yield { name: c.company_name, url: `https://www.shukatsu.jp/company/detail?company_id=${c.company_id}`, key: String(c.company_id), pref: c.address1_prefecture_name || "", grad };
          }
        }
        ctx.log(`ダイヤモンド就活ナビ：${grad} 掲載 ${n}社`);
      }
    },
  };
})();

// ==== careerpark ====
ADAPTERS["careerpark"] = (() => {
  // キャリアパーク就活：中身の大半は記事と、人材紹介（エージェント）・スカウト・既卒向けサービスのイベント。企業の一覧ページは無い。
  //   使えるのはイベント一覧のうち「本選考説明会」（/employ/event/genre/1）と「インターンシップ」（/employ/event/genre/4）だけで、
  //   一覧のカードには社名が出ない（「交通系観光業界大手企業」のように伏せてあることが多い）ので、イベントの詳細ページを1件ずつ開き、
  //   JSON-LD の organizer（＝主催企業）と所在地を読む（2026-11 実測：一覧は 343件＋82件の日程で、イベントとしては46件。試しでは21件中11社が残った）。
  //   運営会社（ポート株式会社）自身の「キャリアパーク就職エージェント」、人材紹介会社が他社につなぐ会、卒年が既卒まで広い会
  //   （対象が5学年以上）、27卒・28卒が対象に無い会は除く。それでも主催が人材会社のことは残る

  const B = "https://careerpark.jp";
  const AGENT = /エージェント|お繋ぎ|おつなぎ|ご紹介|推薦ルート|紹介先|スカウト/;

  return {
    id: "careerpark", kind: "list", how: "本選考説明会・インターンシップのイベント一覧から詳細ページを開き、主催企業（JSON-LD の organizer）を取る",
    expect: 20, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const ids = new Set();
      for (const genre of [1, 4]) {
        let pages = Infinity;
        for (let p = 1; p <= pages; p++) {
          const html = await ctx.getText(`${B}/employ/event/genre/${genre}${p > 1 ? `?page=${p}` : ""}`); if (!html) break;
          const total = +((html.match(/([\d,]+)件中/) || [])[1] || "0").replace(/,/g, "");
          if (total) pages = Math.ceil(total / 15);
          // 本体の一覧は「◯件中」から次の「おすすめの就活イベント」まで（その外はおすすめ欄で、ほかの種類のイベントが混ざる）
          const i = html.indexOf("件中"); const j = html.indexOf("おすすめの就活イベント", i);
          const body = i >= 0 ? html.slice(i, j > i ? j : undefined) : "";
          const found = [...body.matchAll(/href="\/employ\/event\/(\d+)["?]/g)].map((m) => m[1]);
          if (!found.length) break;
          for (const id of found) ids.add(id);
        }
      }
      ctx.log(`キャリアパーク：本選考説明会・インターンのイベント ${ids.size}件`);
      for (const id of ids) {
        const url = `${B}/employ/event/${id}`;
        const html = await ctx.getText(url); if (!html) continue;
        let ev = null;
        for (const m of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
          try { const a = JSON.parse(m[1]); for (const x of [].concat(a)) if (x && x["@type"] === "Event") ev = x; } catch {}
        }
        const org = ev && [].concat(ev.organizer || [])[0];
        if (!org || !org.name || /ポート株式会社/.test(org.name)) continue;
        if (AGENT.test(`${ev.name || ""} ${ev.description || ""}`)) continue;
        // 対象の卒年（「2028年卒」など）。既卒まで広く募る会は人材紹介のことが多いので除く
        const years = [...new Set([...html.matchAll(/20(\d\d)年卒/g)].map((m) => +m[1]))];
        if (!years.some((y) => y === 27 || y === 28) || years.length >= 5) continue;
        const grad = years.filter((y) => y === 27 || y === 28).sort((a, b) => b - a).map((y) => y + "卒").join("・");
        yield { name: org.name, url, key: org.name, pref: prefOf(org.address), grad };
      }
    },
  };
})();

// ==== accessshukatsu ====
ADAPTERS["accessshukatsu"] = (() => {
  // アクセス就活（媒体一覧に URL 無し）：名前から公式サイトを探した（2026-11-30）。access-shukatsu.com は在るが robots.txt が 403 を返し、
  //   決まりを確かめられないので読まない（読めない robots は止める決まり）。運営とみられるアクセスグループ（access-t.co.jp）のサイトにも、
  //   掲載企業の一覧への道筋は見当たらない。accessjob.jp は同じグループの就労移行支援で新卒媒体ではない
  return {
    id: "accessshukatsu", kind: "none",
    reason: "公式サイトとみられる access-shukatsu.com の robots.txt が 403 で確かめられない（ほかに掲載企業の一覧が見つからない）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== syukatsu-kaigi ====
ADAPTERS["syukatsu-kaigi"] = (() => {
  // 就活会議：企業ページの大半は学生の口コミ・選考体験記（掲載ではない）なので使わない。企業が自分で出している説明会・インターンの一覧
  //   /companies/events/search?page=N だけを新卒の掲載とみなす（2026-11 実測 404社・1面10社）。素の HTML で、会社ごとのカードに
  //   社名（data-company-id 付きのリンク）・本社の都道府県、続くイベントのカードに「2027卒」「2028卒」の札がある。
  //   サイトマップは static.syukatsu-kaigi.jp に置かれていて、そちらの robots.txt が 403 で確かめられないので使わない。
  //   運営会社（ポート株式会社）自身のイベントは除く

  const B = "https://syukatsu-kaigi.jp";
  return {
    id: "syukatsu-kaigi", kind: "list", how: "企業が出す説明会・インターンの一覧（10社/面）を全面読み、会社ごとのカードから社名・本社・卒年を取る",
    expect: 400, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let pages = Infinity;
      for (let p = 1; p <= pages; p++) {
        const html = await ctx.getText(`${B}/companies/events/search${p > 1 ? `?page=${p}` : ""}`); if (!html) break;
        const total = +((html.match(/全<span>([\d,]+)<\/span>件中/) || [])[1] || "0").replace(/,/g, "");
        if (total) pages = Math.ceil(total / 10);
        // 会社のカード（h3 の中の data-company-id 付きリンク）で区切り、次の会社のカードまでをその会社のイベントとみなす
        const heads = [...html.matchAll(/<h3 class='c-panel-variant2__heading'>\s*<a [^>]*data-company-id="(\d+)" href="\/companies\/\d+\/events">([\s\S]*?)<\/a>/g)];
        if (!heads.length) break;
        for (let i = 0; i < heads.length; i++) {
          const seg = html.slice(heads[i].index, i + 1 < heads.length ? heads[i + 1].index : html.indexOf("p-paginate", heads[i].index + 1));
          const name = stripTags(heads[i][2]);
          if (!name || /^ポート株式会社$/.test(name)) continue;
          const pref = prefOf(stripTags((seg.match(/<li>本社：([^<]*)<\/li>/) || [])[1] || ""));
          const grads = [...new Set([...seg.matchAll(/>20(2\d)卒</g)].map((m) => m[1] + "卒"))].sort().reverse();
          yield { name, url: `${B}/companies/${heads[i][1]}/events`, key: heads[i][1], pref, grad: grads.join("・") };
        }
      }
    },
  };
})();

// ==== openwork ====
ADAPTERS["openwork"] = (() => {
  // OpenWork：大半は社員クチコミ（掲載ではない）と中途の求人なので使わない。学生向けの「新卒採用企業一覧」
  //   /job_search_result?n=1&u=std（n=1＝新卒）だけを新卒の掲載とみなす。画面は Vue で描くが、最初の HTML の
  //   <input id='jobList' data-_v-jsdata="..."> に1面25件の求人（社名・会社の master_id・題名）が JSON で入っている（2026-11 実測 1,277件・52面）。
  //   面送りは &page=N（&p= は都道府県の絞り込みなので使わない）。求人は会社ごとに複数あるので社数はこれより少ない。
  //   勤務地は載るが本社ではないので pref は空。卒年は題名・職種名の「27卒」などから取る
  const B = "https://www.openwork.jp";
  const dec = (s) => s.replace(/&quot;/g, "\"").replace(/&#039;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  function jsdata(html, id) {
    const m = html.match(new RegExp(`id=['"]${id}['"][^>]*data-_v-jsdata="([^"]*)"`));
    try { return m ? JSON.parse(dec(m[1])) : null; } catch { return null; }
  }

  return {
    id: "openwork", kind: "list", how: "新卒採用企業一覧（求人25件/面）を全面読み、埋め込み JSON から社名と卒年を取る",
    expect: 500, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let pages = Infinity;
      for (let p = 1; p <= pages; p++) {
        const html = await ctx.getText(`${B}/job_search_result?n=1&u=std${p > 1 ? `&page=${p}` : ""}`); if (!html) break;
        const pg = jsdata(html, "paginationVm"); const jobs = jsdata(html, "jobList");
        if (pg && pg.numberOfTotal) pages = Math.ceil(pg.numberOfTotal / (pg.numberOfPerPage || 25));
        if (!Array.isArray(jobs) || !jobs.length) break;
        for (const j of jobs) {
          if (!j.company_name || !j.master_id) continue;
          const grads = [...new Set([...`${j.title || ""} ${j.free_text_occupation || ""}`.matchAll(/(2\d)卒/g)].map((m) => m[1] + "卒"))].sort().reverse();
          yield { name: j.company_name, url: `${B}/company.php?m_id=${j.master_id}`, key: j.master_id, grad: grads.join("・") };
        }
      }
    },
  };
})();

// ==== nikki ====
ADAPTERS["nikki"] = (() => {
  // みん就（みんなの就職活動日記、https://www.nikki.ne.jp/、2026-11 確認）：学生の掲示板・選考体験記・人気企業ランキングのサイト。
  //   企業ページは学生の書き込みのために全社分あり、「インターン企業を探す（掲載企業 2,858社）」も口コミのある会社の数で、
  //   会社が新卒の募集を出した一覧ではない。サイトマップもトップ・規約など10件だけ。合同説明会の出展社は催しごとの告知ページに散らばっている
  return {
    id: "nikki", kind: "none",
    reason: "口コミ・掲示板のサイトで、会社が新卒の募集を出している一覧が無い（企業ページは書き込み用に全社分あり、掲載の印にならない）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== unistyleinc ====
ADAPTERS["unistyleinc"] = (() => {
  // unistyle（https://unistyleinc.com/、2026-11 確認）：内定者のエントリーシート・選考レポート・就活記事のデータベース。
  //   企業ページ（/companies/{id}）は ES と体験記を会社ごとにまとめたもので、会社が新卒の募集を出した一覧ではない。
  //   サイトマップも companies・entry_sheets・columns などの記事系だけで、募集・イベントの一覧は無い
  return {
    id: "unistyleinc", kind: "none",
    reason: "ES・選考レポート・記事のサイトで、会社が新卒の募集を出している一覧が無い（企業ページは ES を会社ごとにまとめたもの）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== shukatsu-note ====
ADAPTERS["shukatsu-note"] = (() => {
  // 就活ノート（https://shukatsu-note.com/）：2026-11-30 に確かめたところ、名前は引けるが https・http とも接続できない（つながらずに時間切れ）。
  //   www 付きも同じで、似た名前の shukatsu-note.jp は別の会社の採用ページへ転送される。サイトが閉じているか止まっているとみなす
  return {
    id: "shukatsu-note", kind: "none",
    reason: "公式サイト shukatsu-note.com に https・http とも接続できない（2026-11-30 確認。閉鎖または停止とみられる）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== job-hari-match ====
ADAPTERS["job-hari-match"] = (() => {
  // はりまっち（兵庫・播磨の新卒向け就職サイト）：企業検索の画面は JS で描くが、画面自身が呼ぶ公開の JSON
  //   （/ajax/search/、robots で許可）を2本呼べば全社がそろう（2026-11 実測 122社）。
  //   1本目 get_company_search_ajax.php を条件なしで呼ぶと掲載中の企業 ID（CID）が全部返り、
  //   2本目 get_company_result_list_ajax.php にその ID を渡すと社名・電話・都道府県番号・住所が返る。
  //   中途向けは別サイト（career.hari-match.com）なので、ここに出る企業はすべて新卒の掲載

  const B = "https://job.hari-match.com";
  const FORM = { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest" };
  const parse = (t) => { try { return JSON.parse(t); } catch { return null; } };

  return {
    id: "job-hari-match", kind: "list", how: "企業検索の画面が呼ぶ公開 JSON（掲載企業 ID の一覧→企業情報）を2回呼ぶ", expect: 120, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const r1 = await ctx.get(B + "/ajax/search/get_company_search_ajax.php", { method: "POST", body: "", headers: FORM, accept: "application/json" });
      const ids = (r1.status === 200 && parse(r1.text)?.ary_cid) || [];
      ctx.log(`はりまっち：掲載企業 ${ids.length}社`);
      if (!ids.length) return;
      // 画面と同じく「0=ID&1=ID…」の形で渡す
      const body = ids.map((c, i) => `${i}=${encodeURIComponent(c)}`).join("&");
      const r2 = await ctx.get(B + "/ajax/search/get_company_result_list_ajax.php", { method: "POST", body, headers: FORM, accept: "application/json" });
      const rows = (r2.status === 200 && parse(r2.text)?.ary_data) || [];
      for (const e of rows) {
        // 「yokoyama（株式会社横山基礎工事）」のように愛称の後ろのかっこに正式な社名があれば、そちらを使う
        let name = String(e.CompanyName || "").trim();
        const m = name.match(/[（(]([^（）()]*(?:株式会社|有限会社|合同会社|法人|組合)[^（）()]*)[）)]\s*$/);
        if (m) name = m[1].trim();
        const pid = +e.PrefID;   // 都道府県の番号（28＝兵庫県）。JIS の順なので PREFS の並びと同じ
        yield { name, url: e.top_url || "", key: String(e.CID || e.CompanyCode || name), pref: pid >= 1 && pid <= 47 ? PREFS[pid - 1] : "", phone: e.Tel || "", grad: "" };
      }
    },
  };
})();

// ==== meidaisha ====
ADAPTERS["meidaisha"] = (() => {
  // 名大社 新卒ナビ（愛知・岐阜・三重）：画面は JS で描くが、企業を探す画面自身が呼ぶ公開 JSON
  //   （/api/v1/get-companies、robots.txt は 403 で決まり無し）に、掲載企業が1ページ20社ずつ全部出る（2026-11 実測 562社＝29ページ）。
  //   並びは呼ぶたびに入れ替わるので、1ページ目で返る searchToken を2ページ目以降にも付けて並びを固定する
  //   （付けないと同じ会社が何度も出て、ほかの会社が抜ける）。各ページの先頭には PR 枠の会社がもう1社まざるが、key で重複は消える。
  //   新卒専用のサイトなので、出る会社はすべて新卒の掲載。卒年は会社ごとの「受付中の卒年」から取る。
  //   注意：このサイトは S3 の上にあり、robots.txt が無いと「403 AccessDenied（XML）」を返す（無いファイルはどれも同じ 403）。
  //   中身は 404 と同じ「決まりが無い」なので読んでよいが、fetch.js が 401/403 を「閉じられている」として止めるため、
  //   fetch.js がこの形の 403 を 404 と同じに扱うまでは定期の読み取りが止まる

  const B = "https://shushoku.meidaisha.co.jp";
  return {
    id: "meidaisha", kind: "list", how: "企業を探す画面が呼ぶ公開 JSON（get-companies）を searchToken で並びを固めて全ページ読む", expect: 560, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let token = "", pages = 1;
      for (let p = 1; p <= pages && p <= 200; p++) {
        const j = await ctx.getJson(`${B}/api/v1/get-companies?page=${p}${token ? "&searchToken=" + encodeURIComponent(token) : ""}`);
        const r = j?.result; if (!r) break;
        if (!token) {
          token = r.searchToken || "";
          const pg = r[".f-paging"] || {}; pages = Math.ceil((+pg.countAll || 0) / (+pg.countPerPage || 20)) || 1;
          ctx.log(`名大社：掲載 ${pg.countAll}社・${pages}ページ`);
        }
        const rows = r[".f-companies-list"] || []; if (!rows.length) break;
        for (const c of rows) {
          // 「日本技建株式会社【NDSグループ】」の【】はグループ名の飾りなので外す
          const name = String(c.companyDetailName || "").replace(/【[^】]*】/g, "").trim();
          const years = (c[".f-graduate-years-list"] || []).filter((y) => y.status).map((y) => String(y.year).slice(2) + "卒");
          yield { name, url: `${B}/?p=corp_detail&id=${c.companyId}`, key: String(c.companyId), pref: prefOf(c.companyDetailAddress) || (/^名古屋市/.test(c.companyDetailAddress || "") ? "愛知県" : ""), grad: years.join(",") };
        }
      }
    },
  };
})();

// ==== niigata-job ====
ADAPTERS["niigata-job"] = (() => {
  // にいがた就職応援団ナビ：卒年ごとに分かれたサイト（/2027/・/2028/）の「企業検索結果」（search/list_result.html）が
  //   条件なしで掲載企業を全部、静的 HTML で出す（2026-11 実測 27卒 340社＝50社×7ページ、28卒 361社＝30社×13ページ、重ならない会社は 431社）。
  //   中途向けは別サイト（career.niigata-job.ne.jp）なので、ここは新卒の掲載だけ。
  //   同じ会社が両方の卒年に載るので、全部読んでから卒年をまとめて返す。
  //   本社所在地は「新潟市中央区」のように県名が無い（新潟県内）か「新潟県外（首都圏）」の形なので、県名があればそれ、
  //   市町村だけなら新潟県、県外とだけ書かれていれば空にする。「採用ホームページ」が会社のサイトならそれを web に入れる

  const B = "https://www.niigata-job.ne.jp";
  // 「ALSOK　新潟綜合警備保障株式会社」のように、全角空白の前がブランド名で後ろに正式な社名があれば後ろを使う
  //   ほかにも「【アクシアル リテイリンググループ】」「（博報堂ＤＹグループ）」のような飾りや、「 新潟工場」「 新潟支店」の拠点名が
  //   後ろに付くので、残りに会社の形（株式会社など）があるときだけ外す（「JA共済連新潟（全国共済…）」のように外すと社名が消えるものは残す）
  const FORM = /株式会社|有限会社|合同会社|法人|組合|相互会社/;
  const BRANCH = /^(?:.*(?:工場|支店|支社|事業所|事業部|研究所|センター|カンパニー|テラス|営業所|本部|BU)|新潟|新潟県)$/;
  function cleanName(s) {
    let t = stripTags(s).replace(/\s+/g, " ").trim();
    const parts = t.split(" ");
    if (parts.length > 1 && !FORM.test(parts[0])) { const i = parts.findIndex((p) => FORM.test(p) && p.replace(FORM, "").length > 0); if (i > 0) t = parts.slice(i).join(" "); }
    const strip = (x, re) => { const y = x.replace(re, "").trim(); return FORM.test(y) ? y : x; };
    t = strip(t, /【[^】]*】/g);
    t = strip(t, /\s*[（(][^（）()]*[）)]\s*$/);
    for (let w = t.split(" "); w.length > 1 && BRANCH.test(w[w.length - 1]) && FORM.test(w.slice(0, -1).join(" ")); w = t.split(" ")) t = w.slice(0, -1).join(" ");
    return t;
  }
  return {
    id: "niigata-job", kind: "list", how: "卒年ごとの企業検索結果（条件なし）を全ページ読む", expect: 430, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const top = await ctx.getText(B + "/");
      const years = [...new Set([...top.matchAll(/niigata-job\.ne\.jp\/(20\d\d)\/index\.html/g)].map((m) => m[1]))].sort();
      const all = new Map();
      for (const y of years) {
        for (let p = 1; p <= 60; p++) {
          const html = await ctx.getText(`${B}/${y}/search/list_result.html${p > 1 ? "?page=" + p : ""}`); if (!html) break;
          const total = +((html.match(/<em>(\d+)<\/em>社中/) || [])[1] || 0);
          const upto = +((html.match(/<em>\d+〜(\d+)<\/em>社/) || [])[1] || 0);
          if (p === 1) ctx.log(`にいがた就職応援団ナビ：${y}年卒 ${total}社`);
          // 1社ずつのかたまりは <h3><a href="c/company.html?cmp_id=…"> で始まる
          const blocks = html.split(/<h3><a href="c\/company\.html\?cmp_id=/).slice(1);
          for (const b of blocks) {
            const id = (b.match(/^(\d+)/) || [])[1]; if (!id) continue;
            const name = cleanName((b.match(/^\d+"[^>]*>([\s\S]*?)<\/a>/) || [])[1] || "");
            const loc = stripTags((b.match(/本社所在地<\/dt>\s*<dd>([\s\S]*?)<\/dd>/) || [])[1] || "");
            // 「新潟県外（首都圏）」は県名の文字を含むので、先に県外かどうかを見る
            const pref = /県外/.test(loc) || !loc ? "" : prefOf(loc) || "新潟県";
            const site = (b.match(/<a href="(https?:\/\/[^"]+)"[^>]*>採用ホームページ/) || [])[1] || "";
            const cur = all.get(id) || { name, url: `${B}/${y}/c/company.html?cmp_id=${id}`, key: id, pref, web: /niigata-job\.ne\.jp/.test(site) ? "" : site, grads: [] };
            cur.grads.push(y.slice(2) + "卒"); all.set(id, cur);
          }
          if (!blocks.length || !upto || upto >= total) break;
        }
      }
      for (const it of all.values()) yield { ...it, grad: [...new Set(it.grads)].join(",") };
    },
  };
})();

// ==== jobkita-shukatsu ====
ADAPTERS["jobkita-shukatsu"] = (() => {
  // ジョブキタ就活（北海道）：卒年ごとの「企業を探す」一覧（/shukatsu/<卒年>/job/list/?page=N）が静的 HTML で、
  //   1枚のカードに1社（社名＋その会社の求人）が並ぶ（2026-11 実測 27卒 求人378件・20件ずつ19ページ、会社はサイトマップで約240社）。
  //   インターン募集は別の一覧（/shukatsu/<卒年>/internship/list/、28卒 108件・6ページ）なので、求人の無い会社は grad を「インターン」にする。
  //   中途・アルバイトは同じドメインの別の場所（/hrs/ など）にあり、/shukatsu/ の下だけ読むので混ざらない。
  //   一覧に所在地が無く、本社が道外の会社（日立パワーソリューションズなど）も載るので、pref は入れない

  const B = "https://www.jobkita.jp/shukatsu";
  // 一覧の社名は「(株)星野リゾート【北海道エリア】」「株式会社北源（セコマグループ）」「テックファースト(株) 北海道支店」のように
  //   略記や飾りが付くので、略記は正式に戻し、飾り・支店名は残りに会社の形があるときだけ外す
  const FORM = /株式会社|有限会社|合同会社|法人|組合|相互会社/;
  function cleanName(s) {
    let t = s.replace(/[(（]株[)）]/g, "株式会社").replace(/[(（]有[)）]/g, "有限会社").replace(/^(株式会社|有限会社)\s+/, "$1").trim();
    const strip = (x, re) => { const y = x.replace(re, "").trim(); return FORM.test(y) ? y : x; };
    t = strip(t, /【[^】]*】/g);
    t = strip(t, /\s*[（(](?:[^（）()]|[（(][^（）()]*[）)])*[）)]\s*$/);
    t = strip(t, /\s+\S*(?:支店|支社|営業所|事業所|工場)$/);
    return t;
  }
  return {
    id: "jobkita-shukatsu", kind: "list", how: "卒年ごとの企業一覧（求人・インターン）を全ページ読む", expect: 270, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const top = await ctx.getText(B + "/");
      const years = [...new Set([...top.matchAll(/\/shukatsu\/(20\d\d)\//g)].map((m) => m[1]))].sort();
      const all = new Map();   // 社名 → 会社（同じ会社が求人ごと・卒年ごとに別の番号で出るので社名でまとめる）
      for (const y of years) {
        for (const kind of ["job", "internship"]) {
          for (let p = 1; p <= 80; p++) {
            const html = await ctx.getText(`${B}/${y}/${kind}/list/${p > 1 ? "?page=" + p : ""}`); if (!html) break;
            if (p === 1) ctx.log(`ジョブキタ就活：${y}年卒の${kind === "job" ? "求人" : "インターン"} ${(stripTags(html).match(/検索結果\s*(\d+)件/) || [])[1] || 0}件`);
            const cards = html.split(/data-ana-area="jobList_jobcard"/).slice(1);
            for (const c of cards) {
              const name = cleanName(stripTags((c.match(/class="accountName">([\s\S]*?)<\/h2>/) || [])[1] || ""));
              const id = (c.match(new RegExp(`/shukatsu/${y}/${kind}/detail/(\\d+)/`)) || [])[1];
              // 運営会社（北海道アルバイト情報社）自身の掲載は営業リードの判定に使えないので外す
              if (!name || !id || /北海道アルバイト情報社/.test(name)) continue;
              const cur = all.get(name) || { name, url: `${B}/${y}/${kind}/detail/${id}/${kind === "job" ? "company" : "0001"}/`, key: id, grads: new Set() };
              cur.grads.add(kind === "job" ? y.slice(2) + "卒" : "インターン"); all.set(name, cur);
            }
            // 次のページへのリンクが無ければ終わり
            if (!cards.length || !html.includes(`/list/?page=${p + 1}"`)) break;
          }
        }
      }
      for (const it of all.values()) {
        // 本選考の掲載がある会社は卒年だけ、インターンだけの会社は「インターン」
        const g = [...it.grads]; const yrs = g.filter((x) => x !== "インターン");
        yield { name: it.name, url: it.url, key: it.key, grad: (yrs.length ? yrs : g).join(",") };
      }
    },
  };
})();

// ==== kocchake ====
ADAPTERS["kocchake"] = (() => {
  // Kocchake!（秋田県の就職情報サイト。運営は秋田県 移住・定住促進課）：2026-11-30 に確かめると、トップを含めて
  //   全ページが「メンテナンス中」の案内（AmazonS3 の静的ページ、2026-11-27 更新）に差し替わっていて、robots.txt・sitemap.xml も 503。
  //   robots を確かめられないサイトは fetch.js の決まりで読みに行けないため、再開するまで読まない（再開したら作り直す）
  return {
    id: "kocchake", kind: "none",
    reason: "2026-11-27 からサイト全体がメンテナンス中（全ページが案内ページ、robots.txt も 503）で企業一覧を読めない。再開したら読み取りを作り直す",
    how: "", expect: 0, delayMs: 2000, everyDays: 7,
    async *list() {},
  };
})();

// ==== yamagata-np-yamanavi ====
ADAPTERS["yamagata-np-yamanavi"] = (() => {
  // やまがた就活ナビ（山形新聞）：企業を検索する一覧は無く、ページ1枚に山形新聞が開く合同企業説明会（天職 Live など）の
  //   「出展企業」が社名だけで並ぶ（2026-11 実測 12社）。出展企業は新卒（対象「20XX年卒業見込み」）を採る会社なので、これを掲載とみなす。
  //   ページに住所・電話は無い（「山形県内企業」向けの会だが本社が県外の会社も出るので、都道府県は入れない）

  const URL0 = "https://www.yamagata-np.jp/yamanavi/";
  return {
    // 読めるのは7月に終わった合同説明会の出展企業12社だけで、転職者向けも混ざる。いまの新卒掲載の根拠にならないので使わない（2026-11-30）
    id: "yamagata-np-yamanavi", kind: "none", reason: "企業を探す一覧が無い。トップに出ているのは終わった合同説明会の出展企業（12社・転職者向けも混在）だけで、いまの新卒掲載の根拠にならない", how: "トップページの合同企業説明会の出展企業（company_item）を読む", expect: 12, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const html = await ctx.getText(URL0); if (!html) return;
      // 対象の卒年は「2027年卒業見込み」の書き方から取る（無ければ空）
      const y = (stripTags(html).match(/(20\d\d)年卒業見込み/) || [])[1];
      const grad = y ? `${y.slice(2)}卒` : "";
      for (const m of html.matchAll(/<div class="company_item">([\s\S]*?)<\/div>/g)) {
        const name = stripTags(m[1]); if (!name) continue;
        yield { name, url: URL0, key: name, grad };
      }
    },
  };
})();

// ==== shimotsuke-navi ====
ADAPTERS["shimotsuke-navi"] = (() => {
  // とちぎ就活ナビ（下野新聞）：卒年ごとに /2027/・/2028/ のサイトがあり、企業検索 search/index.php?action=search を条件なしで開くと
  //   その年の掲載企業が1ページに全部並ぶ（2026-11 実測 27卒 35社・28卒 24社）。並んだ各社に「（宇都宮市）」のような本社の所在地が付くので、
  //   市町村なら栃木県、県名ならその県を入れる。「採用終了」の印が付いた会社もその年の新卒を載せていたので含める

  const B = "https://www.shimotsuke-navi.com";
  // 媒体の略記（（株）など）と〔グループ名〕・事業所名の飾りを外して正式な社名にする
  function formal(s) {
    let t = String(s || "").replace(/〔[^〕]*〕/g, "")
      .replace(/（株）|\(株\)/g, "株式会社").replace(/（有）|\(有\)/g, "有限会社").replace(/（一社）/g, "一般社団法人")
      .replace(/（公社）/g, "公益社団法人").replace(/（社福）/g, "社会福祉法人").replace(/（医）/g, "医療法人").replace(/（学）/g, "学校法人")
      .replace(/\s+/g, " ").trim();
    // 「京浜精密工業（株）鹿沼工場」のような事業所名は外す（会社として突き合わせるため）
    t = t.replace(/(株式会社|有限会社)\s*\S*(工場|支店|支社|営業所|事業所)$/, "$1");
    return t;
  }
  return {
    id: "shimotsuke-navi", kind: "list", how: "卒年ごとのサイトの企業検索（条件なし、1ページに全社）を読む", expect: 45, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      // いま開いている卒年はトップページのリンク（/2027/・/2028/ など）から決める（毎年増えるため）
      const top = await ctx.getText(B + "/");
      const years = [...new Set([...top.matchAll(/href="\/?(20\d\d)\/(?:index\.php)?"/g)].map((m) => m[1]))].sort().reverse();
      if (!years.length) years.push(String(new Date().getFullYear() + 2));
      // 同じ会社が両方の年に載るので、社名でまとめて卒年を「28卒・27卒」のように並べる（ID は年ごとに振り直されることがある）
      const all = new Map();
      for (const y of years) {
        const html = await ctx.getText(`${B}/${y}/search/index.php?action=search`); if (!html) continue;
        let n = 0;
        for (const m of html.matchAll(/<h2 class="name"><a href="\.\.\/corporate\/\?id=(\d+)[^"]*">([^<]*)<\/a>[\s\S]*?<\/h2>\s*<p class="type">([^<]*)<\/p>/g)) {
          const loc = (m[3].match(/】\(([^)]+)\)/) || [])[1] || "";
          const pref = prefOf(loc) || (/[市町村]$/.test(loc) ? "栃木県" : "");
          n++;
          const name = formal(stripTags(m[2])); const g = `${y.slice(2)}卒`;
          const cur = all.get(name);
          if (cur) { if (!cur.grad.includes(g)) cur.grad += "・" + g; }
          else all.set(name, { name, url: `${B}/${y}/corporate/index.php?id=${m[1]}`, key: name, pref, grad: g });
        }
        ctx.log(`とちぎ就活ナビ ${y}：${n}社`);
      }
      yield* all.values();
    },
  };
})();

// ==== g-jumps ====
ADAPTERS["g-jumps"] = (() => {
  // ぐんま就活ナビ（上毛新聞、旧ぐんま就活ジャンプス）：WordPress のサイトで、企業一覧 /company/ の1ページに掲載企業が全社並ぶ
  //   （「掲載企業（122社）」と出る。2026-11 実測 122社。wp-sitemap-posts-company と同じ数）。2027卒向けの入口 /2027/ も同じ一覧を指すので、
  //   卒年は一覧ページの題名「ぐんま就活ナビ2028」から取る。WP の REST API は企業を出していない（rest_no_route）。
  //   一覧には社名だけ（電話・URL は企業ページにあるが、社名が一覧で取れるので1社ずつは開かない）

  const B = "https://g-jumps.jp";
  // 媒体の略記（㈱・（株）など）と全角の空白を正式な形に直し、【AKAOグループ】・（略称：…）・（グループ各社の列挙）・支社名の飾りを外す
  function formal(s) {
    return String(s || "").replace(/【[^】]*】/g, "").replace(/[（(][^（）()]*[）)]\s*$/, "").replace(/^\(医\)|^（医）/, "医療法人")
      .replace(/㈱|（株）|\(株\)/g, "株式会社").replace(/㈲|（有）|\(有\)/g, "有限会社")
      .replace(/（一社）/g, "一般社団法人").replace(/（公社）/g, "公益社団法人").replace(/（社福）/g, "社会福祉法人")
      .replace(/(株式会社|有限会社)[\s　]+/g, "$1").replace(/[\s　]+(株式会社|有限会社)/g, "$1").replace(/[\s　]+/g, " ").trim()
      .replace(/(株式会社|有限会社)\S*(工場|支店|支社|営業所|事業所)$/, "$1");
  }
  return {
    id: "g-jumps", kind: "list", how: "企業一覧 /company/（1ページに全社）を読む", expect: 120, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const html = await ctx.getText(B + "/company/"); if (!html) return;
      const y = (stripTags((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "").match(/ナビ\s*(20\d\d)/) || [])[1];
      const grad = y ? `${y.slice(2)}卒` : "";
      ctx.log(`ぐんま就活ナビ：${stripTags((html.match(/掲載企業（\d+社）/) || [""])[0])}`);
      for (const m of html.matchAll(/<a href="(https:\/\/g-jumps\.jp\/company\/(\d+)\/)">[\s\S]*?<h2 class="p-companies__name">([\s\S]*?)<\/h2>/g)) {
        yield { name: formal(stripTags(m[3])), url: m[1], key: m[2], grad };
      }
    },
  };
})();

// ==== chibacari ====
ADAPTERS["chibacari"] = (() => {
  // 千葉キャリ（ちばキャリ）：トップは /career/ に飛び、載っているのは転職（中途）の求人だけ。
  //   サイトマップ・サイト内の案内・採用担当向けの案内（/saiyo）を見ても新卒の求人や新卒向けの企業一覧が無く、
  //   リンク先の「ちばキャリスカウト」（offerkul.com/chiba/）も転職のスカウト（2026-11-30 実測）
  return {
    id: "chibacari", kind: "none",
    reason: "転職（中途）の求人サイトで、新卒の掲載企業の一覧が無い（姉妹のスカウトも転職向け）",
    how: "", expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== sizcari ====
ADAPTERS["sizcari"] = (() => {
  // しずキャリ：画面は Nuxt で、企業一覧はサイト自身が呼ぶ公開 JSON（api.sizcari.jp/webapi/portal/company/search、POST）から出ている。
  //   条件を空（searchItem: "all"）にすると、掲載中の全社（27卒・28卒の掲載）が1回で返る（2026-11-30 実測 255社。ページ分けなし）。
  //   robots.txt は sizcari.jp・api.sizcari.jp とも無い（404）。社名・本社住所・掲載年度は一覧の JSON にあるので企業ページは開かない

  const API = "https://api.sizcari.jp/webapi/portal/company/search";
  // 画面の検索条件の初期値と同じ形（空にすると全件）
  const COND = { searchCompanyTypeList: [], searchJobTypeList: [], searchWorkPlaceList: [], searchFeatureTagList: [], searchOrientationDateList: [],
    searchOrientationFormatList: [], searchPersonalityTypeId: null, searchEnrolledSchool: null, searchYearList: [], searchKeyword: "", searchItem: "all" };

  return {
    id: "sizcari", kind: "list", how: "サイトの公開 JSON（企業検索）を条件なしで1回呼ぶ", expect: 250, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const r = await ctx.get(API, { method: "POST", body: JSON.stringify({ searchCondition: COND }), headers: { "Content-Type": "application/json" }, accept: "application/json" });
      if (r.status !== 200) throw new Error(`しずキャリの企業検索が ${r.status} を返しました`);
      const recs = (JSON.parse(r.text).companyRecords) || [];
      ctx.log(`しずキャリ：企業検索に ${recs.length}社`);
      for (const x of recs) {
        const raw = String(x.company_name || "");
        // 媒体の運営（就職情報センター）や事務局の枠は会社の掲載ではない
        if (/しずキャリ|就職情報センター/.test(raw)) continue;
        // 「株式会社タカラ・エムシー【フードマーケットマム】」の【】はブランド・グループ名の飾りなので外す（【】しか無ければ中身を使う）
        const name = raw.replace(/【[^】]*】/g, "").trim() || raw.replace(/[【】]/g, "").trim();
        // 住所に県名が無い会社（「静岡市駿河区…」）も多いので、県名が無ければ静岡の媒体なので静岡県とみなす
        const addr = String(x.company_address || "");
        const pref = prefOf(addr) || (addr ? "静岡県" : "");
        // 掲載年度の印（【27卒】【28卒以降】）を「27卒・28卒」にする
        const grads = [...new Set((x.year_marks || [x.year_mark]).map((m) => (String(m || "").match(/(\d{2})卒/) || [])[1]).filter(Boolean))].sort();
        yield { name, url: `https://sizcari.jp/portal/company/${x.manuscript_id}/main/`, key: String(x.company_id || x.manuscript_id), pref,
          grad: grads.length ? grads.map((g) => g + "卒").join("・") : (x.year ? String(x.year).slice(2) + "卒" : "") };
      }
    },
  };
})();

// ==== jobnavi-i ====
ADAPTERS["jobnavi-i"] = (() => {
  // いしかわ就活スマートナビ（石川県の学生向け就活サイト）：企業検索（/search）の静的 HTML に掲載企業が1ページ10社ずつ並ぶ。
  //   条件なしの一覧は ?list=1,2,… でページ送りでき、件数表示「556件中」から最後のページが分かる（2026-11-30 実測 556社・56ページ）。
  //   社名と「所在地：…」は一覧にあるので企業ページ（detail_company）は開かない。卒年は企業ごとには出ていない。robots.txt は無い（404）

  const B = "https://jobnavi-i.jp/search";
  return {
    id: "jobnavi-i", kind: "list", how: "企業検索の一覧（?list=N&type=location）を最後のページまで読む", expect: 550, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 1;
      for (let p = 1; p <= last && p <= 200; p++) {
        const html = await ctx.getText(`${B}?list=${p}&type=location`); if (!html) break;
        const total = +((html.match(/([\d,]+)件中/) || [])[1] || "0").replace(/,/g, "");
        if (p === 1) { last = Math.ceil(total / 10) || 1; ctx.log(`いしかわ就活スマートナビ：${total}社・${last}ページ`); }
        let n = 0;
        // 1社ぶん＝<h3><a href="…detail_company?id=…">社名</a></h3> のあとの「所在地：…」
        for (const m of html.matchAll(/<h3><a href="(https:\/\/jobnavi-i\.jp\/detail_company\?id=(\d+))"[^>]*>([\s\S]*?)<\/a><\/h3>([\s\S]{0,600})/g)) {
          const name = stripTags(m[3]); if (!name) continue; n++;
          const addr = (stripTags(m[4]).match(/所在地：([^／]*)/) || [])[1] || "";
          yield { name, url: m[1], key: m[2], pref: prefOf(addr) };
        }
        if (!n) break;   // 並びが変わって読めなくなったら、空のページを読み続けない
      }
    },
  };
})();

// ==== fukui-syukatsu ====
ADAPTERS["fukui-syukatsu"] = (() => {
  // 就活ふくい（福井商工会議所の新卒就活サイト）：求人一覧（/job/）の静的 HTML に、いま載っている企業の求人カードが並ぶ
  //   （2026-11-30 実測「該当企業件数 10 件」・1ページで全部）。社名はカードの p.title にあるので求人ページは開かない。
  //   卒年は一覧に出ていない（新卒の求人だけのサイト）。会員の会社なので所在地は福井県とみなす

  const B = "https://fukui-syukatsu.com";
  // 「㈱福岡」「（株）鯖江村田製作所」の略記を正式な表記にそろえる
  const fullName = (s) => s.replace(/㈱|[（(]株[）)]/g, "株式会社").replace(/㈲|[（(]有[）)]/g, "有限会社").trim();

  return {
    id: "fukui-syukatsu", kind: "list", how: "求人一覧（/job/）のカードから社名を読む", expect: 10, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seenPage = new Set(); let url = B + "/job/";
      for (let i = 0; url && i < 30; i++) {
        seenPage.add(url);
        const html = await ctx.getText(url); if (!html) break;
        if (i === 0) ctx.log(`就活ふくい：${stripTags((html.match(/該当企業件数[\s\S]{0,40}?件/) || [""])[0])}`);
        for (const m of html.matchAll(/href="\s*(\/job\/single-job\.php\?id=(\d+))"[\s\S]{0,600}?<p class="title">([^<]*)<\/p>/g)) {
          const name = fullName(stripTags(m[3])); if (!name) continue;
          yield { name, url: B + m[1], key: m[2], pref: "福井県" };
        }
        // いまは1ページに収まっているが、増えて「次へ」が付いたらたどる
        const next = (html.match(/<a[^>]+href="([^"]+)"[^>]*>\s*(?:次へ|次の|&gt;|›|»)/) || [])[1];
        url = next ? new URL(next.replace(/&amp;/g, "&"), B + "/job/").href : "";
        if (seenPage.has(url)) url = "";
      }
    },
  };
})();

// ==== 291jobs-shinsotsu ====
ADAPTERS["291jobs-shinsotsu"] = (() => {
  // 291JOBS新卒（福井県公式）：求人検索（search/recruit.php）は GET だと一覧が出ず、画面と同じく POST（mode=6・page=N）で
  //   1ページ100件の求人が静的 HTML で返る（2026-11-30 実測 646件・7ページ、同じ会社の求人が並ぶので会社は257社）。
  //   「企業検索」（1,275社）は求人の無い登録企業も含むので、いま新卒の求人を出している会社がわかる求人検索の方を使う。
  //   社名・会社の市町村・対象の卒年（「2027年3月卒業予定者対象」）は一覧にあるので求人ページは開かない。robots は特定のボットだけ禁止

  const URL_ = "https://291jobs.pref.fukui.lg.jp/shinsotsu/search/recruit.php";
  // 一覧の「(敦賀市)」は県名が付かない。福井県の市町なら福井県、それ以外（「(金沢市)」など）は県が決められないので空にする
  const FUKUI = /^(福井市|敦賀市|小浜市|大野市|勝山市|鯖江市|あわら市|越前市|坂井市|(吉田郡)?永平寺町|(今立郡)?池田町|(南条郡)?南越前町|(丹生郡)?越前町|(三方郡)?美浜町|(大飯郡)?高浜町|(大飯郡)?おおい町|(三方上中郡)?若狭町)/;

  return {
    id: "291jobs-shinsotsu", kind: "list", how: "求人検索を POST でページ送りして社名を読む（会社ごとにまとめる）", expect: 255, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 1;
      for (let p = 1; p <= last && p <= 50; p++) {
        const r = await ctx.get(URL_, { method: "POST", body: `keyword=&mode=6&page=${p}`, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        if (r.status !== 200) break;
        const html = r.text;
        if (p === 1) {
          last = Math.max(1, ...[...html.matchAll(/btnClick\((\d+)\)/g)].map((m) => +m[1]));
          ctx.log(`291JOBS新卒：求人 ${stripTags((html.match(/<span class="Num">([\d,]+)<\/span>/) || [])[1] || "?")}件・${last}ページ`);
        }
        // 求人1件＝ moveDetail(求人ID) の見出しに <span>社名</span> <span>(市町村)</span>、その下に「（2027年3月卒業予定者対象）」
        const blocks = html.split(/<li class="unit1 ReResultList">/).slice(1);
        if (!blocks.length) break;
        for (const b of blocks) {
          const h = b.match(/moveDetail\((\d+)\)[\s\S]*?<span>([^<]*)<\/span>\s*<span>\(([^)]*)\)<\/span>/); if (!h) continue;
          const name = stripTags(h[2]).replace(/(株式会社|有限会社|合同会社)\s+/, "$1").replace(/\s+(株式会社|有限会社|合同会社)$/, "$1");   // 「株式会社 ミツヤ」の空白をつめる
          const city = h[3].trim();
          const y = (b.match(/(\d{4})年\d+月卒業予定者対象/) || [])[1];
          // 求人ID ではなく社名で見分ける（同じ会社の別の求人を1社にまとめる）
          yield { name, url: `${URL_.replace("recruit.php", "recruit_detail.php")}?ID=${h[1]}`, key: name, pref: prefOf(city) || (FUKUI.test(city) ? "福井県" : ""), grad: y ? y.slice(2) + "卒" : "" };
        }
      }
    },
  };
})();

// ==== okajob ====
ADAPTERS["okajob"] = (() => {
  // オカジョブ（岡山・シーズ）：新卒は卒年ごとのサイト（okajob.com/2027/・/2028/）に分かれ、それぞれの企業検索（search/）を
  //   条件なしで開くと掲載企業が全社、1ページ10社で並ぶ（2026-11 実測 27卒 62社・28卒 59社、重なりを除いて75社）。社名は一覧のリンクにある。
  //   トップの www は中途・アルバイト・転職サイトへの入口も兼ねるので、卒年サイトのリンクだけを拾う。
  //   企業ページには本社所在地・電話があるが、一覧に社名があるので1社ずつは開かない（pref・phone は空）

  // 媒体が付ける【グループ名】や「 中四国エリア」「 ○○支店」「（ブランド名）」などの飾りを外して正式な社名にする
  const cleanName = (s) => s.replace(/【[^】]*】|［[^］]*］|＜[^＞]*＞/g, " ").replace(/\s*[（(][^）)]*[）)]$/, "").replace(/\s+\S*(エリア|支店|支社|営業所|事業所|事業部)$/, "").replace(/\s+/g, " ").trim();

  const B = "https://okajob.com";
  return {
    id: "okajob", kind: "list", how: "卒年サイト（/2027/・/2028/ など）の企業検索を条件なしで全ページ読む", expect: 75, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      // いま開いている卒年はトップのリンクで分かる（古い年は消え、新しい年が足される）
      const top = await ctx.getText("https://www.okajob.com/");
      let years = [...new Set([...top.matchAll(/okajob\.com\/(20\d\d)\//g)].map((m) => m[1]))].sort().reverse();
      if (!years.length) { const y = new Date().getFullYear(); years = [String(y + 2), String(y + 1)]; }
      // 同じ会社は卒年をまたいで同じ cmp_id なので、まとめて「28卒・27卒」にする
      const all = new Map();
      for (const y of years) {
        let last = 1, got = 0;
        for (let p = 1; p <= last && p <= 50; p++) {
          const html = await ctx.getText(`${B}/${y}/search/` + (p > 1 ? `?page=${p}` : "")); if (!html) break;
          if (p === 1) { const m = [...html.matchAll(/search\/\?page=(\d+)/g)].map((x) => +x[1]); last = m.length ? Math.max(...m) : 1; ctx.log(`オカジョブ ${y}：${stripTags((html.match(/検索結果<\/strong>([\s\S]{0,80}?社)/) || [])[1] || "")}`); }
          let n = 0;
          for (const m of html.matchAll(/search__list--title--inner[\s\S]{0,300}?<a href="company\/detail\.html\?cmp_id=(\d+)">([\s\S]*?)<\/a>/g)) {
            const id = m[1]; const name = cleanName(stripTags(m[2])); n++;
            if (!name || /^株式会社シーズ$/.test(name)) continue;   // 運営会社（シーズ）自身も自社の採用で載っているので外す
            const g = `${String(y).slice(2)}卒`; const cur = all.get(id);
            if (cur) { if (!cur.grads.includes(g)) cur.grads.push(g); } else all.set(id, { id, name, y, grads: [g] });
          }
          got += n; if (!n) break;
        }
      }
      for (const c of all.values()) yield { name: c.name, url: `${B}/${c.y}/company/detail.html?cmp_id=${c.id}`, key: c.id, grad: c.grads.join("・") };
    },
  };
})();

// ==== hirojob ====
ADAPTERS["hirojob"] = (() => {
  // ヒロジョブ（広島・シーズ、オカジョブと同じ作り）：新卒は卒年ごとのサイト（hirojob.com/2027/・/2028/）に分かれ、それぞれの企業検索（search/）を
  //   条件なしで開くと掲載企業が全社、1ページ10社で並ぶ（2026-11 実測 27卒 27社・28卒 24社、重なりを除いて32社）。社名は一覧のリンクにある。
  //   トップの www は中途・アルバイト・転職サイトへの入口も兼ねるので、卒年サイトのリンクだけを拾う。
  //   企業ページには本社所在地・電話があるが、一覧に社名があるので1社ずつは開かない（pref・phone は空）

  // 媒体が付ける【グループ名】や「 中四国エリア」「 ○○支店」「（ブランド名）」などの飾りを外して正式な社名にする
  const cleanName = (s) => s.replace(/【[^】]*】|［[^］]*］|＜[^＞]*＞/g, " ").replace(/\s*[（(][^）)]*[）)]$/, "").replace(/\s+\S*(エリア|支店|支社|営業所|事業所|事業部)$/, "").replace(/\s+/g, " ").trim();

  const B = "https://hirojob.com";
  return {
    id: "hirojob", kind: "list", how: "卒年サイト（/2027/・/2028/ など）の企業検索を条件なしで全ページ読む", expect: 32, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      // いま開いている卒年はトップのリンクで分かる（古い年は消え、新しい年が足される）
      const top = await ctx.getText("https://www.hirojob.com/");
      let years = [...new Set([...top.matchAll(/hirojob\.com\/(20\d\d)\//g)].map((m) => m[1]))].sort().reverse();
      if (!years.length) { const y = new Date().getFullYear(); years = [String(y + 2), String(y + 1)]; }
      // 同じ会社は卒年をまたいで同じ cmp_id なので、まとめて「28卒・27卒」にする
      const all = new Map();
      for (const y of years) {
        let last = 1, got = 0;
        for (let p = 1; p <= last && p <= 50; p++) {
          const html = await ctx.getText(`${B}/${y}/search/` + (p > 1 ? `?page=${p}` : "")); if (!html) break;
          if (p === 1) { const m = [...html.matchAll(/search\/\?page=(\d+)/g)].map((x) => +x[1]); last = m.length ? Math.max(...m) : 1; ctx.log(`ヒロジョブ ${y}：${stripTags((html.match(/検索結果<\/strong>([\s\S]{0,80}?社)/) || [])[1] || "")}`); }
          let n = 0;
          for (const m of html.matchAll(/search__list--title--inner[\s\S]{0,300}?<a href="company\/detail\.html\?cmp_id=(\d+)">([\s\S]*?)<\/a>/g)) {
            const id = m[1]; const name = cleanName(stripTags(m[2])); n++;
            if (!name || /^株式会社シーズ$/.test(name)) continue;   // 運営会社（シーズ）自身も自社の採用で載っているので外す
            const g = `${String(y).slice(2)}卒`; const cur = all.get(id);
            if (cur) { if (!cur.grads.includes(g)) cur.grads.push(g); } else all.set(id, { id, name, y, grads: [g] });
          }
          got += n; if (!n) break;
        }
      }
      for (const c of all.values()) yield { name: c.name, url: `${B}/${c.y}/company/detail.html?cmp_id=${c.id}`, key: c.id, grad: c.grads.join("・") };
    },
  };
})();

// ==== kagawajob ====
ADAPTERS["kagawajob"] = (() => {
  // カガワジョブ（香川・シーズ）：2026-11 に確かめたところ kagawajob.com・www.kagawajob.com とも名前が引けず（DNS にアドレスが無い）サイトにつながらない。
  //   運営のシーズの新卒事業ページもオカジョブ・ヒロジョブしか挙げておらず、媒体は終わったとみなす
  return {
    id: "kagawajob", kind: "none", expect: 0, delayMs: 2000, everyDays: 30,
    reason: "サイトが閉鎖されている（2026-11 時点で kagawajob.com がつながらず、運営のシーズの新卒事業もオカジョブ・ヒロジョブだけ）",
    async *list() {},
  };
})();

// ==== furusato-tori-info-torinavi ====
ADAPTERS["furusato-tori-info-torinavi"] = (() => {
  // とっとり就活ナビ（ふるさと鳥取県定住機構）：新卒求人検索（recruit-search/search.html）を条件なしで開くと、いま載っている
  //   新卒の求人が全件、1ページ12件で並ぶ（2026-11 実測 268件・23ページ・127社、どれも「【2027年3月卒】」付き）。1件ごとに会社名がある。
  //   企業検索（corporate-search）は求人を出していない登録企業も入る（344社）ので使わない＝求人がある会社だけを新卒の掲載とみなす。
  //   勤務地は「東部地区」など県内の地区しか出ず、本社の住所は一覧に無いので pref は空

  const B = "https://furusato.tori-info.co.jp/torinavi/recruit-search";
  // 「イサナドットネット株式会社 鳥取営業所」のように拠点名が、「湖山医療福祉グループ 社会福祉法人 湖成会」のように
  //   グループ名が付くことがあるので、会社（法人）名だけにする
  //   「株式会社ISEKI Japan 中四国カンパニー」「○○株式会社 鳥取△△センター」の拠点名は、社名の側に会社の種類が付いているときだけ外す
  //   （「公益財団法人 鳥取県建設技術センター」のように、センターまでが正式名の法人を削らないため）
  const cleanName = (s) => s.replace(/^\S*グループ\S*\s+(?=\S*(株式会社|有限会社|法人|合同会社|\(有\)|\(株\)|（有）|（株）))/, "")
    .replace(/【[^】]*】|＜[^＞]*＞/g, " ").replace(/\s*[（(][^）)]*[）)]$/, "").replace(/\s+\S*(営業所|支店|支社|事業所|出張所)$/, "")
    .replace(/^(\S+(?:株式会社|有限会社)|(?:株式会社|有限会社)\S+)((?:\s\S+)?)\s+\S*(センター|カンパニー)$/, "$1$2").replace(/\s+/g, " ").trim();

  return {
    id: "furusato-tori-info-torinavi", kind: "list", how: "新卒求人検索を条件なしで全ページ読み、求人の会社をまとめる", expect: 125, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seen = new Map(); let last = 1;
      for (let p = 1; p <= last && p <= 80; p++) {
        const html = await ctx.getText(`${B}/search${p > 1 ? `.p${p}` : ""}.html`); if (!html) break;
        if (p === 1) { const m = [...html.matchAll(/search\.p(\d+)\.html/g)].map((x) => +x[1]); last = m.length ? Math.max(...m) : 1; ctx.log(`とっとり就活ナビ：求人 ${(html.match(/([\d,]+)件/) || [])[1] || "?"}件・${last}ページ`); }
        let n = 0;
        for (const card of html.split(/class="card card-pickup"/).slice(1)) {
          const id = (card.match(/recruit-search\/(\d+)\/\d+\//) || [])[1];
          const raw = stripTags((card.match(/<h5 class="title title-small">([\s\S]*?)<\/h5>/) || [])[1] || "");
          const title = stripTags((card.match(/<h3 class="title title-small">([\s\S]*?)<\/h3>/) || [])[1] || "");
          if (!id || !raw) continue; n++;
          // 「【2027年3月卒】」から卒年を取る（同じ会社の求人が複数の卒年にまたがれば並べる）
          const y = (title.match(/(20\d\d)年\d+月卒/) || [])[1]; const g = y ? `${y.slice(2)}卒` : "";
          const cur = seen.get(id);
          if (cur) { if (g && !cur.grads.includes(g)) cur.grads.push(g); continue; }
          seen.set(id, { id, name: cleanName(raw), url: "https://furusato.tori-info.co.jp" + (card.match(/\/torinavi\/recruit-search\/\d+\/\d+\//) || [""])[0], grads: g ? [g] : [] });
        }
        if (!n) break;
      }
      for (const c of seen.values()) yield { name: c.name, url: c.url, key: c.id, pref: "", grad: c.grads.join("・") };
    },
  };
})();

// ==== gogo-jobcafe-shimane ====
ADAPTERS["gogo-jobcafe-shimane"] = (() => {
  // ジョブカフェしまね：求人検索（/job/search_result）は「募集対象：新卒」（recruit_graduate_flg=1）で絞れて、1ページ20件の求人が並ぶ
  //   （2026-11 実測 25ページ・約490求人・約300社）。同じサイトに一般（中途）求人もあるので、新卒の絞り込みを必ず付ける。
  //   「掲載企業一覧」（/job/company）は中途だけの会社も混ざるので使わない。
  //   社名は求人カードの見出し（sav_ttl）、会社の番号は「気になる」ボタンの company_id。卒年は求人名の「（2027卒）」から取る。
  //   カードにあるのは勤務地で、会社の所在地ではないので pref は空にする（企業ページは1社ずつ開かない）

  const B = "https://www.gogo-jobcafe-shimane.jp";
  return {
    id: "gogo-jobcafe-shimane", kind: "list", how: "求人検索を「新卒」で絞って全ページ読み、求人カードの社名を会社ごとにまとめる", expect: 300, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seen = new Set();
      let last = 1;
      for (let p = 1; p <= last && p <= 80; p++) {
        const html = await ctx.getText(`${B}/job/search_result?recruit_graduate_flg=1` + (p > 1 ? `&page=${p}` : "")); if (!html) break;
        // ページ送りのいちばん大きい番号が最終ページ
        for (const m of html.matchAll(/recruit_graduate_flg=1&(?:amp;)?page=(\d+)/g)) last = Math.max(last, +m[1]);
        const boxes = html.split('class="job_item_box"').slice(1);
        if (!boxes.length) break;
        for (const b of boxes) {
          // 念のため「新卒」の札が付いた求人だけにする
          if (!/tag_recruit">\s*新卒/.test(b)) continue;
          const id = (b.match(/company_id="(\d+)"/) || [])[1];
          const name = stripTags((b.match(/class="sav_ttl">([\s\S]*?)<\/p>/) || [])[1] || "").replace(/[　\s]+/g, " ").trim();
          if (!id || !name || seen.has(id)) continue;
          seen.add(id);
          const title = stripTags((b.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1] || "");
          const y = title.match(/(?:20)?(\d\d)卒/);
          yield { name, url: `${B}/job/company/${id}`, key: id, grad: y ? `${y[1]}卒` : "" };
        }
      }
      ctx.log(`ジョブカフェしまね：新卒求人のある会社 ${seen.size}社`);
    },
  };
})();

// ==== joby ====
ADAPTERS["joby"] = (() => {
  // やまぐちジョブナビ（山口しごとセンター）：企業検索（/job-navi/search_company/）を「求人公開：学卒」（publish[0]=gakusotsu）で絞ると、
  //   学卒（大学・短大・専門などの新卒）向けの求人を出している会社だけが1ページ10社で並ぶ（2026-11 実測 30ページ・294社）。
  //   同じサイトに一般（既卒・中途）求人もあるので、学卒の絞り込みを必ず付ける。高校生向けは別の入口（/highschool）で、ここには出ない。
  //   一覧のカードに社名と会社の所在地があるので、企業ページは開かない（電話・公式サイトは一覧に無い）

  const B = "https://www.joby.jp/job-navi/search_company/";
  // 媒体は「(株)」「(有)」と略して書くので、営業リードと突き合わせやすい正式な書き方に戻す
  const ABBR = { "株": "株式会社", "有": "有限会社", "合": "合同会社", "資": "合資会社", "名": "合名会社", "医": "医療法人", "社福": "社会福祉法人", "福": "社会福祉法人", "学": "学校法人", "税": "税理士法人", "協": "協同組合", "一社": "一般社団法人", "公社": "公益社団法人", "一財": "一般財団法人", "公財": "公益財団法人", "NPO": "特定非営利活動法人" };
  function formalName(s) {
    return String(s || "").replace(/[（(](株|有|合|資|名|医|社福|福|学|税|協|一社|公社|一財|公財|NPO)[）)]/g, (_, k) => ABBR[k]).replace(/[　\s]+/g, " ").trim();
  }

  return {
    id: "joby", kind: "list", how: "企業検索を「学卒」の求人公開で絞って全ページ読む（社名・所在地は一覧から）", expect: 294, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 1, n = 0;
      for (let p = 1; p <= last && p <= 100; p++) {
        // 一覧のページ送りは ?paged=N だが、取りに行くと /page/N/ へ転送されるので、はじめから転送先を開く（相手の手間を1回減らす）
        const html = await ctx.getText(B + (p > 1 ? `page/${p}/` : "") + "?publish%5B0%5D=gakusotsu"); if (!html) break;
        for (const m of html.matchAll(/publish%5B0%5D=gakusotsu&(?:#038;|amp;)?paged=(\d+)/g)) last = Math.max(last, +m[1]);
        const items = html.split('class="company-list_item"').slice(1);
        if (!items.length) break;
        for (const li of items) {
          const id = (li.match(/single-company\/\?company_id=(\d+)/) || [])[1];
          const name = formalName(stripTags((li.match(/class="company-list_title">([\s\S]*?)<\/h3>/) || [])[1] || ""));
          if (!id || !name) continue;
          const addr = stripTags((li.match(/所在地<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/) || [])[1] || "");
          n++;
          yield { name, url: `https://www.joby.jp/job-navi/single-company/?company_id=${id}`, key: id, pref: prefOf(addr) };
        }
      }
      ctx.log(`やまぐちジョブナビ：学卒求人のある会社 ${n}社`);
    },
  };
})();

// ==== switch-navi ====
ADAPTERS["switch-navi"] = (() => {
  // スイッチナビ（愛媛・スイッチ）：企業検索（/search/result.html）を条件なしで開くと、掲載中の会社が1ページ8件で並ぶ
  //   （2026-11 実測「20社 掲載中」＝卒年ごとの掲載20件・会社にまとめて14社、3ページ）。新卒の就活サイトで、社名の前に「【28卒】」「【27卒】」と卒年が付く。
  //   同じ会社が卒年ごとに別の掲載（別の cmp_id）になるので、社名でまとめて「28卒・27卒」にする。
  //   一覧には勤務地しか無く会社の所在地が無いので、pref は空（企業ページは1社ずつ開かない）。robots.txt は無い（404）

  const B = "https://switch-navi.jp";
  return {
    id: "switch-navi", kind: "list", how: "企業検索を条件なしで全ページ読み、社名の【〇〇卒】で卒年をまとめる", expect: 14, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const all = new Map();
      let last = 1;
      for (let p = 1; p <= last && p <= 30; p++) {
        const html = await ctx.getText(`${B}/search/result.html?free_words=` + (p > 1 ? `&page_id=${p}` : "")); if (!html) break;
        for (const m of html.matchAll(/result\.html\?free_words=&(?:amp;)?page_id=(\d+)/g)) last = Math.max(last, +m[1]);
        const items = html.split('class="company-item"').slice(1);
        if (!items.length) break;
        for (const li of items) {
          const id = (li.match(/detail\.html\?cmp_id=(\d+)/) || [])[1];
          // 見出しの後ろの <span> は業種なので、その手前までが社名
          const raw = stripTags((li.match(/class="company-item-name">([^<]*)/) || [])[1] || "");
          const grads = [...raw.matchAll(/【\s*(?:20)?(\d\d)\s*卒\s*】/g)].map((m) => `${m[1]}卒`);
          const name = raw.replace(/【[^】]*】/g, "").replace(/[　\s]+/g, " ").trim();
          if (!id || !name) continue;
          const cur = all.get(name) || { name, url: `${B}/company/detail.html?cmp_id=${id}`, key: name, grads: new Set() };
          grads.forEach((g) => cur.grads.add(g));
          all.set(name, cur);
        }
      }
      ctx.log(`スイッチナビ：掲載 ${all.size}社`);
      for (const c of all.values()) yield { name: c.name, url: c.url, key: c.key, grad: [...c.grads].sort().reverse().join("・") };
    },
  };
})();

// ==== kenjin ====
ADAPTERS["kenjin"] = (() => {
  // ケンジン（KENjIN・高知の企業 就職ナビ）：学生向けの企業検索（/gak/2220/2220.asp）は POST のフォームで、結果は素の HTML で返る
  //   （以前「JS 描画」と見ていたのは、トップの入口が JS の飾りだっただけ。2026-11 に確かめ直した）。
  //   - 検索はセッション（ASP の Cookie）が無いと 500 になるので、先に学生トップ（/gak/2100/2100.asp）を開いて Cookie をもらう
  //   - 業種を全部チェックすると、掲載の全社（2026-11 実測 1,069社）が1ページ40社で並ぶ。並びは乱数（seed）なので、
  //     2ページ目からは結果に入っているページ送りのフォーム（pager）の値をそのまま送り返して、同じ並びのまま読む
  //   - 各社の名前の横に新卒採用の状況（募集中・終了・検討中・未定・見送・採用無し・空欄）が出る。会社紹介だけの掲載も多いので、
  //     今季の新卒採用をしている「募集中」「終了」だけを返す（2026-11 実測 募集中 約270社）
  //   - 社会人（中途）向けは /ten/ の別ページで、この検索には出ない
  //   ページは Shift_JIS なので、バイトのまま受け取って自分で読み替える。一覧に所在地は無いので pref は空
  const B = "https://www.kenjin.ne.jp";
  const GYOSYU = ["11", "12", "13", "21", "22", "23", "31", "32", "33", "41", "42", "43", "51", "52", "53", "54", "61", "62", "63", "71", "81"];
  const OK = /^(募集中|終了)$/;
  const sjis = new TextDecoder("shift_jis");
  const ABBR = { "株": "株式会社", "有": "有限会社", "合": "合同会社", "資": "合資会社", "名": "合名会社", "医": "医療法人", "社福": "社会福祉法人", "福": "社会福祉法人", "学": "学校法人", "税": "税理士法人", "協": "協同組合", "一社": "一般社団法人", "公社": "公益社団法人", "一財": "一般財団法人", "公財": "公益財団法人", "NPO": "特定非営利活動法人" };
  // 媒体は「(株)」と略し、「／〇〇グループ」と添えることがあるので、正式な書き方に戻して添え書きは外す
  function formalName(s) {
    return String(s || "").replace(/[／/].*$/, "").replace(/[（(](株|有|合|資|名|医|社福|福|学|税|協|一社|公社|一財|公財|NPO)[）)]/g, (_, k) => ABBR[k]).replace(/[　\s]+/g, " ").trim();
  }
  const unesc = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).trim();

  return {
    id: "kenjin", kind: "list", how: "学生向け企業検索（POST）を業種すべてで全ページ読み、新卒採用が「募集中」「終了」の会社だけ返す", expect: 70,   // 2026-11-30 の通し試験で実測 73社（検索結果が2ページ目の途中で終わる。270 は見積もり違い）
    delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let cookie = "";
      const keep = (r) => { const sc = r.headers?.getSetCookie?.() || []; for (const c of sc) { const kv = c.split(";")[0]; const k = kv.split("=")[0]; cookie = cookie.split("; ").filter((x) => x && !x.startsWith(k + "=")).concat(kv).join("; "); } };
      keep(await ctx.get(`${B}/gak/2100/2100.asp`, { binary: true }));
      const post = async (body) => {
        const r = await ctx.get(`${B}/gak/2220/2220.asp`, { method: "POST", body, binary: true,
          headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie, Referer: `${B}/gak/2100/2100.asp` } });
        keep(r); return r.status === 200 ? sjis.decode(r.buffer) : "";
      };
      const first = new URLSearchParams([["search_mode", "job"], ["dispcon", "1"], ...GYOSYU.map((g) => ["detailGyosyu", g])]);
      let html = await post(first.toString());
      const total = +((html.match(/件／(\d+)件中/) || [])[1] || 0);
      const pager = (html.match(/<form name="pager"[\s\S]*?<\/form>/) || [])[0] || "";
      const fields = [...pager.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], unesc(m[2])]);
      const pages = Math.ceil(total / 40);
      ctx.log(`ケンジン：掲載 ${total}社（${pages}ページ）`);
      let n = 0;
      for (let p = 0; p < pages && p < 60; p++) {
        if (p > 0) {
          if (!fields.length) break;
          html = await post(new URLSearchParams(fields.map(([k, v]) => [k, k === "page" ? String(p) : v])).toString());
        }
        if (!html) break;
        for (const m of html.matchAll(/2210a\.asp\?CODE=(\d+)">\s*<table class="item_title">\s*<tr>\s*<th>([^<]*)<\/th>\s*(?:<td>([^<]*)<\/td>)?/g)) {
          const status = unesc(m[3]).replace(/　/g, "").trim();
          if (!OK.test(status)) continue;
          const name = formalName(unesc(m[2])); if (!name) continue;
          n++;
          yield { name, url: `${B}/gak/2210/2210a.asp?CODE=${m[1]}`, key: m[1] };
        }
      }
      ctx.log(`ケンジン：新卒採用が募集中・終了の会社 ${n}社`);
    },
  };
})();

// ==== tksjob ====
ADAPTERS["tksjob"] = (() => {
  // とくしま就活ナビ：サイト全体が Cloudflare の自動アクセス遮断の内側にあり、robots.txt もトップページも 403（「Attention Required」）になる
  //   （2026-11-30 実測。ブラウザ相当の UA でも同じ）。素の HTTP では一覧も robots も読めないので読まない
  return {
    id: "tksjob", kind: "none",
    reason: "サイト全体が Cloudflare の自動アクセス遮断で守られていて、robots.txt もトップページも 403 になる（素の HTTP では読めない）",
    expect: 0, everyDays: 30,
  };
})();

// ==== jobnavi-tokushima ====
ADAPTERS["jobnavi-tokushima"] = (() => {
  // ジョブナビとくしま（徳島県の公式サイト）：企業一覧 /companies は「新卒求人」「一般求人」で絞れる。
  //   新卒求人（target_kind=C300）で絞った一覧を1ページ20社ずつ読む（2026-11-30 実測 90社・5ページ。絞らないと全752社で中途も混ざる）。
  //   一覧には社名と「所在地の市町村」が出る。市町村の選択肢は徳島県内だけで、県外の会社は「その他」になる
  //   （例：岡山市の会社が「その他」）ので、県内の市町村名なら 徳島県、その他なら空にする。電話・公式サイトは一覧に無い

  const B = "https://jobnavi.pref.tokushima.lg.jp";
  const Q = "target_kind%5B%5D=C300";
  return {
    id: "jobnavi-tokushima", kind: "list", how: "企業一覧を「新卒求人」で絞って全ページ読む（社名と所在地の市町村）", expect: 90, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 1;
      for (let p = 1; p <= last && p <= 100; p++) {
        const html = await ctx.getText(p === 1 ? `${B}/companies?${Q}` : `${B}/companies/index.p${p}.html?${Q}`); if (!html) break;
        if (p === 1) {
          for (const m of html.matchAll(/index\.p(\d+)\.html\?target_kind/g)) last = Math.max(last, +m[1]);
          ctx.log(`ジョブナビとくしま：新卒求人 ${stripTags((html.match(/class="number">([^<]*)/) || [])[1] || "?")}社・${last}ページ`);
        }
        let n = 0;
        for (const m of html.matchAll(/<article class="company-(\d+)[^"]*">([\s\S]*?)<\/article>/g)) {
          const body = m[2];
          const name = stripTags((body.match(/class="company-descrtion">([\s\S]*?)<\/h2>/) || [])[1] || "");
          const area = stripTags((body.match(/class="company-area">([^<]*)/) || [])[1] || "");
          n++;
          yield { name, url: `${B}/companies/${m[1]}.html`, key: m[1], pref: area && area !== "その他" && /[市郡町村]$/.test(area) ? "徳島県" : "" };
        }
        if (!n) break;
      }
    },
  };
})();

// ==== saga-job ====
ADAPTERS["saga-job"] = (() => {
  // さがジョブナビ（佐賀県の公式サイト）：新卒・中途（uji.）・高校生（hs.）でサイトが分かれていて、新卒は ss.saga-job.jp。
  //   新卒サイトの企業検索（条件なし）が1ページ20社で全社を出す（2026-11-30 実測 1,420社・71ページ）。ページ送りは画面の JS が
  //   ?p=番号 を付けて同じ検索を出し直しているだけなので、その URL を順に読む。一覧には社名しか無い。
  //   所在地での絞り込み（a=佐賀県以外）はサイト側でエラーになるので使わない（企業ページには所在地・電話があるが、社名が一覧で取れるので開かない）

  const B = "https://ss.saga-job.jp";
  return {
    id: "saga-job", kind: "list", how: "新卒サイト（ss.）の企業検索を条件なしで全ページ読む（社名だけ）", expect: 1400, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 1;
      for (let p = 1; p <= last && p <= 200; p++) {
        const html = await ctx.getText(`${B}/search/?mode=search&ca=&job=&a=&c2=&jword=${p > 1 ? "&p=" + p : ""}`); if (!html) break;
        if (p === 1) {
          last = +((html.match(/totalPages:\s*(\d+)/) || [])[1] || 1);
          ctx.log(`さがジョブナビ：${(html.match(/\/\s*([\d,]+)件を表示/) || [])[1] || "?"}社・${last}ページ`);
        }
        let n = 0;
        for (const m of html.matchAll(/<h5[^>]*card-title[^>]*>([\s\S]*?)<\/h5>\s*<a href="\.\.\/company\/\?c=(\d+)"/g)) {
          n++;
          yield { name: stripTags(m[1]).replace(/　/g, " "), url: `${B}/company/?c=${m[2]}`, key: m[2] };
        }
        if (!n) break;
      }
    },
  };
})();

// ==== oita-jobpark ====
ADAPTERS["oita-jobpark"] = (() => {
  // オオイタジョブパーク（大分県の新卒専用サイト）：企業一覧 /search/companies が1ページ20社で、社名と所在地（住所）を出す
  //   （2026-11-30 実測 451社・23ページ。サイトマップの企業ページ数 451 と一致）。
  //   企業ページ /companies/{id} は robots.txt の「Disallow: /company」に当たるので開かない（一覧だけで社名と住所が取れる）。
  //   住所は本社のものなので、県外の会社（福岡・東京など）はその県になる

  const B = "https://oita-jobpark.jp";
  return {
    id: "oita-jobpark", kind: "list", how: "企業一覧（/search/companies）を全ページ読む（社名と住所）", expect: 450, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 1;
      for (let p = 1; p <= last && p <= 100; p++) {
        const html = await ctx.getText(`${B}/search/companies${p > 1 ? "?page=" + p : ""}`); if (!html) break;
        if (p === 1) {
          for (const m of html.matchAll(/search\/companies\?page=(\d+)/g)) last = Math.max(last, +m[1]);
          ctx.log(`オオイタジョブパーク：${last}ページ`);
        }
        let n = 0;
        for (const m of html.matchAll(/<a class="[^"]*" href="\/companies\/(\d+)">([\s\S]*?)<\/a>/g)) {
          const body = m[2];
          const name = stripTags((body.match(/<div class="title[^"]*">([\s\S]*?)<\/div>/) || [])[1] || "");
          const addr = stripTags((body.match(/<div class="city[^"]*">([\s\S]*?)<\/div>/) || [])[1] || "");
          n++;
          yield { name, url: `${B}/companies/${m[1]}`, key: m[1], pref: prefOf(addr) };
        }
        if (!n) break;
      }
    },
  };
})();

// ==== kagojob ====
ADAPTERS["kagojob"] = (() => {
  // かごJob（鹿児島県の UI ターン就職サイト）：求人は別ドメインの kagojob.saiyo-job.jp に載っていて、中途・パートも混ざっている。
  //   サイト自身の「雇用形態：新卒採用」の検索（pc_job/list/all/all/all?sk=新卒採用）で新卒の求人だけに絞って読む（2026-11 実測 54求人）。
  //   1ページ目は20件で、続きは「もっと読み込む」（/csaiyo/cmi4/read_more?next_page=N）が、1ページ目で渡された Cookie（_s_sess）の
  //   検索条件のまま20件ずつ返す。Cookie を付けないと条件が引き継がれないので、1ページ目の Set-Cookie を渡す。
  //   あわせて www.kagojob.jp/intern/（インターン・オープンカンパニー、2026-11 実測 42件）の掲載企業を「インターン」として返す。
  //   1社が店舗ごとに複数の求人を出す（b868_04 などの枝番）ので、求人 URL の b番号で会社を見分ける。
  //   一覧の地名は勤務地・開催地で会社の所在地ではないので pref は入れない（電話・公式サイトも一覧に無い）

  const J = "https://kagojob.saiyo-job.jp/csaiyo/cmi4";
  const W = "https://www.kagojob.jp";
  const LEGAL = /(株式会社|有限会社|合同会社|合資会社|合名会社|法人|組合|協会|公社|公庫|金庫|機構|事業団|赤十字社|連合会|支部)/;

  // 「株式会社鹿児島イエローハット_国分店」「コネクシオ株式会社 ドコモショップ大口店」のような店舗・事業所名を外して会社名だけにする
  function companyName(s) {
    let n = stripTags(s).split(/[_＿]/)[0].trim();
    const sp = n.split(/[ 　]+/);
    if (sp.length > 1 && LEGAL.test(sp[0])) n = sp[0];
    return n;
  }
  // 「2027年4月新卒入社」のように卒年が書いてあれば「27卒」にする（書いていなければ空）
  function gradOf(s) { const m = String(s).match(/20(\d\d)年(?:4月)?(?:度)?\s*(?:新卒|入社)/); return m ? `${m[1]}卒` : ""; }

  function* cards(html) {
    for (const b of String(html).split('<div class="job-block">').slice(1)) {
      const m = b.match(/pc_job\/show\/(b\d+)[^/"]*\/(\d+)"/); if (!m) continue;
      const pick = (c) => stripTags((b.match(new RegExp('class="' + c + '">([^<]*)<')) || [])[1] || "");
      const name = companyName(pick("shop_name")); if (!name) continue;
      yield { name, url: `${J}/pc_job/show/${m[0].match(/show\/([^"]+)"/)[1]}`, key: m[1], grad: gradOf(pick("occupation") + " " + pick("job-summary")) };
    }
  }

  return {
    id: "kagojob", kind: "list", how: "求人サイトの「新卒採用」検索の一覧（もっと読み込むで続きを取る）と、インターン一覧を読む", expect: 63, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const r = await ctx.get(`${J}/pc_job/list/all/all/all?sk=${encodeURIComponent("新卒採用")}`);
      if (r.status === 200) {
        const cookie = (r.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
        ctx.log(`かごJob：新卒採用の求人 ${(r.text.match(/鹿児島県すべて<span class="number">(\d+)件/) || [])[1] || "?"}件`);
        yield* cards(r.text);
        // 続きの断片には次のページ番号が書かれていないので、1つずつ増やし、20件に満たなければ終わりとみなす
        const more = /name="next_page" value="2"/.test(r.text);
        for (let next = 2; more && cookie && next <= 50; next++) {
          const p = await ctx.get(`${J}/read_more?next_page=${next}`, { headers: { Cookie: cookie, "X-Requested-With": "XMLHttpRequest" } });
          if (p.status !== 200) break;
          const got = [...cards(p.text)]; if (!got.length) break;
          yield* got;
          if (got.length < 20) break;
        }
      }
      // インターン・オープンカンパニー（WordPress の一覧。/intern/page/N/ で10件ずつ）
      for (let page = 1; page <= 30; page++) {
        const html = await ctx.getText(page === 1 ? `${W}/intern/` : `${W}/intern/page/${page}/`); if (!html) break;
        let n = 0;
        for (const b of html.split('<div class="block fadeup">').slice(1)) {
          const href = (b.match(/href="(https:\/\/www\.kagojob\.jp\/intern\/detail\/[^"]+)"/) || [])[1]; if (!href) continue;
          const name = companyName((b.match(/class="block__company">([^<]*)</) || [])[1] || ""); if (!name) continue;
          const code = decodeURIComponent(href.replace(/^.*\/detail\//, "")).split(/[_/]/)[0];
          n++; yield { name, url: href, key: code || href, grad: "インターン" };
        }
        if (!n || !html.includes(`/intern/page/${page + 1}/`)) break;
      }
    },
  };
})();

// ==== kumamoto-keizai-debut ====
ADAPTERS["kumamoto-keizai-debut"] = (() => {
  // デビュー（Debut・くまもと経済の熊本就職サイト）：企業一覧 companyList.asp は対象で絞れ、「新卒向け」（targetType=275）で
  //   新卒を募集している企業だけが1ページに全社並ぶ（2026-11 実測 118社。条件なしは 133社で、既卒・転職者向けだけの会社が混ざる）。
  //   ページは Shift_JIS なので、文字のまま受け取らずバイト列で受けてから読み替える（fetch.js の getText は UTF-8 決め打ちのため）。
  //   一覧には所在地・電話・公式サイトが無い（企業ページ companyDetail.asp にはあるが、社名は一覧で取れるので開かない）

  const B = "http://www.kumamoto-keizai.co.jp/debut/Work";

  // 「（株）東海日動パートナーズ九州　熊本支店」→「株式会社東海日動パートナーズ九州」：略称を正式な形に戻し、支店・ブランド名を外す
  const LEGAL = /(会社|法人|組合|協会)/;
  function companyName(s) {
    let n = stripTags(s).replace(/【[^】]*】/g, "").replace(/[（(]株[）)]|㈱/g, "株式会社").replace(/[（(]有[）)]|㈲/g, "有限会社").replace(/[（(]資[）)]/g, "合資会社")
      .replace(/[（(]福[）)]/g, "社会福祉法人").replace(/[（(]医[）)]/g, "医療法人").trim();
    // 末尾のかっこ：「熊本郷土料理 青柳（有限会社 青柳）」のように正式名がかっこの中ならそちら、ブランド名・略称なら外す
    const p = n.match(/^(.*?)\s*[（(]([^（()）]*)[）)]$/);
    if (p) n = LEGAL.test(p[2]) && !LEGAL.test(p[1]) ? p[2].replace(/[ 　]+/g, "") : p[1];
    const sp = n.split(/[ 　]+/);
    if (sp.length > 1 && LEGAL.test(sp[0])) n = sp[0];
    return n.trim();
  }
  // 媒体を運営する くまもと経済（株式会社地域経済センター）も一覧に載っているが、掲載企業ではないので外す
  const OWN = /地域経済センター|くまもと経済/;

  return {
    id: "kumamoto-keizai-debut", kind: "list", how: "企業一覧を「新卒向け」で絞った1ページ（Shift_JIS）を読む", expect: 117, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const r = await ctx.get(`${B}/companyList.asp?keyword=&industryType=&jobType=&targetType=275`, { binary: true });
      if (r.status !== 200 || !r.buffer) return;
      const html = new TextDecoder("shift_jis").decode(r.buffer);
      const seen = new Set();
      // 一覧の1社＝ <div class="item companySummary" onclick="goDetail(535,this)"> … <h3 class="companyName" …>社名</h3>
      for (const b of html.split('class="item companySummary"').slice(1)) {
        const id = (b.match(/goDetail\((\d+)/) || [])[1]; if (!id || seen.has(id)) continue; seen.add(id);
        const name = companyName((b.match(/class="companyName"[^>]*>([^<]*)</) || [])[1] || ""); if (!name || OWN.test(name)) continue;
        yield { name, url: `${B}/companyDetail.asp?k_id=${id}`, key: id };
      }
      ctx.log(`デビュー：新卒向けの企業 ${seen.size}社`);
    },
  };
})();

// ==== timesnavi ====
ADAPTERS["timesnavi"] = (() => {
  // タイムス就職ナビ（沖縄タイムス社）：卒年ごとにサイトが分かれていて（/2028/・/2027/）、どちらも検索結果 search/result/ が
  //   条件なしで全社を20件ずつ並べる（2026-11 実測 28卒 413社・27卒 416社、21ページずつ）。新卒専用のサイトなので中途は混ざらない。
  //   企業の番号（detail/?id=N）は卒年をまたいで同じなので、28卒を先に読み、27卒にしか無い会社だけを「27卒」として足す。
  //   媒体の運営（沖縄タイムス社・共催のエスエフシー）は自社も載せているが、掲載企業ではないので外す。
  //   一覧には所在地・電話・公式サイトが無い

  const B = "https://timesnavi.jp";
  const OWN = /沖縄タイムス社|エスエフシー/;

  // 「(株)沖縄銀行【おきなわフィナンシャルグループ】」→「株式会社沖縄銀行」
  function companyName(s) {
    return stripTags(s).replace(/【[^】]*】/g, "").replace(/[（(]株[）)]/g, "株式会社").replace(/[（(]有[）)]/g, "有限会社").replace(/\s+/g, " ").trim();
  }

  return {
    id: "timesnavi", kind: "list", how: "卒年ごとのサイトの検索結果（条件なし・20件ずつ）を全ページ読む（28卒→27卒）", expect: 420, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seen = new Set();
      for (const year of ["2028", "2027"]) {
        let last = 1;
        for (let page = 1; page <= last && page <= 60; page++) {
          const html = await ctx.getText(`${B}/${year}/search/result/index.php?page=${page}&entry=&guidance=&internship=&employment=&type=&`); if (!html) break;
          if (page === 1) {
            const total = +((html.match(/該当件数\s*([\d,]+)件/) || [])[1] || "0").replace(/,/g, "");
            last = Math.max(1, Math.ceil(total / 20));
            ctx.log(`タイムス就職ナビ ${year}：${total}社（${last}ページ）`);
          }
          let n = 0;
          for (const m of html.matchAll(/<h3><a href="\.\.\/detail\/\?id=(\d+)">([^<]+)<\/a><\/h3>/g)) {
            n++;
            const id = m[1]; if (seen.has(id)) continue; seen.add(id);
            const name = companyName(m[2]); if (!name || OWN.test(name)) continue;
            yield { name, url: `${B}/${year}/search/detail/?id=${id}`, key: id, grad: `${year.slice(2)}卒` };
          }
          if (!n) break;
        }
      }
    },
  };
})();

// ==== ryunavi ====
ADAPTERS["ryunavi"] = (() => {
  // りゅうナビ（琉球新報社）：卒年ごとにサイトが分かれていて（/2028/・/2027/）、企業検索 company/search が条件なしで全社を
  //   20件ずつ並べる（2026-11 実測 28卒 84社・27卒 106社）。新卒専用のサイトなので中途は混ざらない。
  //   企業の番号（company/N）は卒年をまたいで同じなので、28卒を先に読み、27卒にしか無い会社だけを「27卒」として足す。
  //   主催の琉球新報社が自社も載せているが、掲載企業ではないので外す。看護（/kango）は合同説明会の案内ページで一覧ではないので読まない。
  //   一覧には所在地・電話・公式サイトが無い

  const B = "https://www.ryunavi.com";
  const OWN = /琉球新報/;

  // 「株式会社 佐久本工機（ホームセンターさくもと）」→「株式会社佐久本工機」：法人格のあとの空白と、末尾の店舗・ブランド名を外す
  function companyName(s) {
    let n = stripTags(s).replace(/【[^】]*】/g, "").replace(/[（(]株[）)]/g, "株式会社").replace(/[（(]有[）)]/g, "有限会社");
    // 「琉球ダイハツ販売 株式会社」「株式会社 南都」のような法人格の前後の空白を詰める（病院名などとの区切りの空白は残す）
    n = n.replace(/\s+(株式会社|有限会社|合同会社)(?=\s|$)/g, "$1").replace(/(株式会社|有限会社|合同会社|医療法人|社会福祉法人|一般社団法人|公益財団法人|一般財団法人|社会医療法人)\s+/g, "$1");
    n = n.replace(/\s*[（(][^（()）]*[）)]\s*$/, "").replace(/\s+(株式会社|有限会社|合同会社)$/, "$1");
    // 「社会医療法人仁愛会 浦添総合病院」「株式会社Anfini 沖縄本社」：法人名のあとの病院・事業所名は外す
    const sp = n.trim().split(/\s+/);
    if (sp.length > 1 && /(会社|法人)/.test(sp[0])) n = sp[0];
    return n.replace(/\s+/g, " ").trim();
  }

  return {
    id: "ryunavi", kind: "list", how: "卒年ごとの企業検索（条件なし・20件ずつ）を全ページ読む（28卒→27卒）", expect: 105, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seen = new Set();
      for (const year of ["2028", "2027"]) {
        for (let page = 1; page <= 50; page++) {
          const html = await ctx.getText(`${B}/${year}/company/search${page > 1 ? `?page=${page}` : ""}`); if (!html) break;
          if (page === 1) ctx.log(`りゅうナビ ${year}：${(html.match(/search__count"><strong>([\d,]+)/) || [])[1] || "?"}社`);
          let n = 0;
          for (const b of html.split('class="company__lists__item"').slice(1)) {
            const id = (b.match(/\/company\/(\d+)"/) || [])[1];
            const raw = (b.match(/company__lists__ttl__main">([^<]+)</) || [])[1];
            if (!id || !raw) continue;
            n++; if (seen.has(id)) continue; seen.add(id);
            const name = companyName(raw); if (!name || OWN.test(name)) continue;
            yield { name, url: `${B}/${year}/company/${id}`, key: id, grad: `${year.slice(2)}卒` };
          }
          if (!n || !html.includes(`search?page=${page + 1}`)) break;
        }
      }
    },
  };
})();

// ==== fukuoka-shukatsu ====
ADAPTERS["fukuoka-shukatsu"] = (() => {
  // 福岡就活Plus：いまは「新卒・第二新卒向けの就活エージェント（人材紹介）」で、企業が自分で載せる就職ナビではない（2026-11 実測）。
  //   サイト内の「求人検索」に約13,650件あるが、番号がハローワークの求人番号の形（末尾21＝2021年受理）で、
  //   サイトマップの最終更新も 2020〜2022 年のまま。中身もタクシー乗務員・看護師など中途向けが中心で、所在地などの欄も空。
  //   いま新卒採用を載せている企業の一覧とは言えないので読まない
  return {
    id: "fukuoka-shukatsu", kind: "none",
    reason: "就活エージェント（人材紹介）のサイトで、企業の掲載一覧が無い。サイト内の求人約13,650件は2021年受理のハローワーク求人を写した古いもので（サイトマップの更新も2020〜2022年で止まっている）、中途・医療福祉が中心のため新卒の掲載としては使えない",
    expect: 0, everyDays: 30,
  };
})();

// ==== wakayama-uiturn ====
ADAPTERS["wakayama-uiturn"] = (() => {
  // UIわかやま就職ガイド（和歌山県）：「企業を探す（新卒採用予定企業）」の検索結果（student/recruit/archive）が素の HTML で読める。
  //   年度（search_year）ごとに分かれていて、2026-11 実測で 2027年春 250社・2026年春 366社（大半が重なる）。1ページ10社（limit を大きくしても10社のまま）。
  //   社名と所在地は一覧に載っているので企業ページは開かない。所在地は「日高郡印南町…」のように県名が無いことが多いので、
  //   県名があればそれを、無ければ和歌山県の市・郡の名前で始まるときだけ和歌山県にする（媒体の地域で決めつけない）

  const B = "https://www.wakayama-uiturn.jp/student/recruit/archive";
  // 和歌山県の市と郡（所在地がこれで始まれば和歌山県の住所と読める）
  const WAKAYAMA = ["和歌山市", "海南市", "橋本市", "有田市", "御坊市", "田辺市", "新宮市", "紀の川市", "岩出市", "海草郡", "伊都郡", "有田郡", "日高郡", "西牟婁郡", "東牟婁郡"];

  return {
    id: "wakayama-uiturn", kind: "list", how: "新卒採用予定企業の検索結果を年度ごと（新しい年度から）にページ送りで読む", expect: 380, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      // 新しい年度から読む（両方の年度に載る会社は、collect が先に読んだ新しい年度の卒年で残す）
      const y = new Date().getFullYear();
      for (const year of [y + 1, y, y + 2].sort((a, b) => b - a)) {
        let total = Infinity;
        for (let p = 1; (p - 1) * 10 < total && p <= 200; p++) {
          const html = await ctx.getText(`${B}?search=1&search_year=${year}&limit=10&pages=${p}`); if (!html) break;
          const m = html.match(/p-search-results__num">[^<]*<span>([\d,]+)<\/span>/);
          total = m ? +m[1].replace(/,/g, "") : 0;
          if (!total) break;   // その年度の掲載がまだ無い（選べない年度）
          if (p === 1) ctx.log(`UIわかやま：${year}年春の新卒採用 ${total}社`);
          const blocks = html.split(/<li class="p-search-results-list__item">/).slice(1);
          // 選べない年度を渡すと絞り込みが効かず全部が出ることがあるので、その年度の印が付いた会社だけを数える
          const label = `${year}年春の新卒採用`;
          if (!blocks.some((b) => b.includes(label))) break;
          for (const b of blocks) {
            if (!b.includes(label)) continue;
            const slug = (b.match(/recruit\/page\/\?slug=([^"&]+)/) || [])[1];
            const name = stripTags((b.match(/item-heading">([\s\S]*?)<\/h2>/) || [])[1] || "");
            if (!slug || !name) continue;
            const addr = stripTags((b.match(/<th>所在地<\/th>\s*<td>([\s\S]*?)<\/td>/) || [])[1] || "");
            const pref = prefOf(addr) || (WAKAYAMA.some((w) => addr.startsWith(w)) ? "和歌山県" : "");
            yield { name, url: `https://www.wakayama-uiturn.jp/student/recruit/page/?slug=${slug}`, key: slug, pref, grad: `${String(year).slice(2)}卒` };
          }
        }
      }
    },
  };
})();

// ==== jimo-navi ====
ADAPTERS["jimo-navi"] = (() => {
  // じもナビ（大学生等のUIターン就職を支える全国の企業紹介サイト）：「地元企業情報」（/company/）の一覧が素の HTML で読める。
  //   2026-11 実測で登録 1,542社・1ページ20社・78ページ。社名と所在地（県名入り）は一覧にあるので企業ページは開かない。
  //   企業ページに卒年や募集の有無は書かれておらず、登録が古い会社（2015年ごろの画像）も多い。新卒向けの企業紹介ではあるが、
  //   「いま新卒を募集中」とまでは言えないので grad は空にする

  const B = "https://jimo-navi.com/company/";
  return {
    // 一覧は読めるが、卒年も募集中かどうかも書かれておらず 2015 年ごろの登録も多い。「いま新卒を募集している」根拠にならないので使わない（2026-11-30）
    id: "jimo-navi", kind: "none", reason: "地元企業の登録一覧で、卒年も募集中かどうかも書かれていない（2015年ごろの登録も多い）。いま新卒を募集している根拠にならないので使わない", how: "地元企業情報の一覧（/company/page/N/）を最後のページまで読む", expect: 1540, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 1;
      for (let p = 1; p <= last && p <= 300; p++) {
        const html = await ctx.getText(p === 1 ? B : `${B}page/${p}/`); if (!html) break;
        if (p === 1) {
          const m = html.match(/class="last"[^>]*href="[^"]*\/page\/(\d+)\//); last = m ? +m[1] : 1;
          ctx.log(`じもナビ：${(html.match(/postCount">([\d,]+)/) || [])[1] || "?"}社・${last}ページ`);
        }
        const blocks = html.split(/<div class="postList">/).slice(1);
        if (!blocks.length) break;
        for (const b of blocks) {
          const m = b.match(/class="companyTtl"><a href="(https:\/\/jimo-navi\.com\/company\/[^"]+)">([\s\S]*?)<\/a>/); if (!m) continue;
          // 「(旧：〇〇)」のような旧社名の添え書きは外す（いまの社名で突き合わせたい）
          const name = stripTags(m[2]).replace(/\s*[（(]旧[：:][\s\S]*$/, "").trim(); if (!name) continue;
          // 企業ページの URL は社名をそのまま %エンコードした長いものなので、見分ける値は元に戻した短い形にする
          let key = m[1].replace(/^.*\/company\/|\/$/g, ""); try { key = decodeURIComponent(key); } catch {}
          const addr = stripTags((b.match(/class="iconAddress">([\s\S]*?)<\/p>/) || [])[1] || "");
          yield { name, url: m[1], key, pref: prefOf(addr) };
        }
      }
    },
  };
})();

// ==== local-syukatsu ====
ADAPTERS["local-syukatsu"] = (() => {
  // LO活（厚生労働省の地方就職の情報サイト）：企業の掲載一覧は無い（2026-11 実測）。
  //   サイトマップに company/ が約440件残っているが更新は 2017〜2019 年で、開くとトップページへ飛ばされる（中身は消えている）。
  //   いまの「企業紹介サイト一覧」（job_offering）は各道府県の企業紹介サイトへのリンク集で、会社の一覧ではない
  return {
    id: "local-syukatsu", kind: "none",
    reason: "国の地方就職の案内サイトで、掲載企業の一覧が無い。古い企業ページ（2017〜2019年）はサイトマップに残っているが開くとトップに飛ばされ、いまの「企業紹介サイト一覧」は各道府県の企業紹介サイトへのリンク集",
    expect: 0, everyDays: 30,
  };
})();

// ==== rikeinavi ====
ADAPTERS["rikeinavi"] = (() => {
  // 理系ナビ：「掲載企業一覧」（/publishcompany）の1ページに、掲載中の全社が業界別に並んでいる（2026-11 実測 114社）。
  //   リンク先のタブ（recruit_28＝28卒の本選考、recruit_27＝27卒、intern＝インターン）で、何の募集を載せているかが分かる。
  //   社名は媒体の表記のまま（「株式会社」が付かず、「〇〇グループ」のこともある）。都道府県・電話は一覧に無い

  const B = "https://rikeinavi.com";
  const GRAD = { recruit_28: "28卒", recruit_27: "27卒", recruit_26: "26卒", recruit_29: "29卒", intern: "インターン" };
  return {
    id: "rikeinavi", kind: "list", how: "掲載企業一覧（/publishcompany）の1ページを読む", expect: 114, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const html = await ctx.getText(B + "/publishcompany"); if (!html) return;
      const re = /<a href="https:\/\/rikeinavi\.com\/company\/([0-9a-f]+)(?:\?tab=(\w+))?">\s*<p class="publishList__companyName[^"]*">([\s\S]*?)<\/p>/g;
      for (const m of html.matchAll(re)) {
        const name = stripTags(m[3]); if (!name) continue;
        // タブの無いリンク・説明会（briefing）は卒年が分からないので空にする
        yield { name, url: `${B}/company/${m[1]}`, key: m[1], grad: GRAD[m[2]] || "" };
      }
    },
  };
})();

// ==== compass-labbase ====
ADAPTERS["compass-labbase"] = (() => {
  // LabBase就職：robots.txt に載っている企業のサイトマップ（sitemap/company.xml）に、掲載企業の company/{id} が全社分ある（2026-11 実測 554社）。
  //   サイトマップには社名が無いので、1社1ページ（会社情報）を開いて、題名から社名、「所在地」から都道府県、「HP」から公式サイトを読む。
  //   検索（/search/）とインターン（/intern）は robots.txt で禁止なので使わない。電話は媒体に載っていない

  const B = "https://compass.labbase.jp";
  // 会社情報の表（<dt>項目</dt><dd>値</dd>）から1項目を取り出す
  function field(html, label) {
    const m = html.match(new RegExp(`<dt[^>]*>\\s*${label}\\s*</dt>[\\s\\S]{0,80}?<dd[^>]*>([\\s\\S]*?)</dd>`));
    return m ? m[1] : "";
  }
  return {
    id: "compass-labbase", kind: "list", how: "企業のサイトマップの会社情報ページを全部読む", expect: 550, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const ids = new Set();
      for await (const loc of ctx.sitemap(B + "/sitemap/company.xml")) { const m = loc.match(/\/company\/(\d+)\/?$/); if (m) ids.add(m[1]); }
      ctx.log(`LabBase就職：サイトマップに ${ids.size}社`);
      for (const id of ids) {
        const url = `${B}/company/${id}`;
        const html = await ctx.getText(url); if (!html) continue;
        const title = stripTags((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "");
        const name = title.replace(/の会社情報[\s\S]*$/, "").trim();
        if (!name || name === title) continue;   // 題名の形が違う＝企業ページでない（消えた会社など）
        const web = ((field(html, "HP").match(/href="(https?:\/\/[^"]+)"/) || [])[1]) || "";
        yield { name, url, key: id, pref: prefOf(stripTags(field(html, "所在地"))), web };
      }
    },
  };
})();

// ==== acaric ====
ADAPTERS["acaric"] = (() => {
  // アカリク：「企業を探す」画面（/company-search）が呼んでいる公開 API（api/v1/talent/job-search/companies?page=N）が、
  //   掲載企業を1ページ100社ずつ返す（2026-11 実測 434社・5ページ。うち新卒の募集がある会社は351社）。ログイン無しで読め、robots.txt も全部許可。
  //   各社の募集（offers）に種類（本採用・インターン・説明会・中途ポスドク）と対象の卒年が入っているので、そこから grad を作る。
  //   中途・ポスドクの募集しか無い会社は新卒の掲載ではないので外す。公式サイトは company_url。都道府県・電話は一覧に無い
  const B = "https://acaric.jp/api/v1/talent/job-search/companies";
  const yy = (y) => (/^20\d\d$/.test(String(y)) ? String(y).slice(2) + "卒" : "");

  return {
    id: "acaric", kind: "list", how: "企業検索の公開 API を100社ずつ全ページ読む", expect: 350, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (let page = 1, last = 1; page <= last && page <= 50; page++) {
        const j = await ctx.getJson(`${B}?page=${page}`); if (!j || !Array.isArray(j.data)) break;
        last = (j.meta && j.meta.last_page) || page;
        for (const c of j.data) {
          const offers = (c.offers || []).filter((o) => String(o.offer_category) !== "1");   // 1＝中途・ポスドク
          if (!offers.length) continue;
          // 本選考（本採用）の卒年を優先し、無ければインターン・説明会の対象卒年。本選考が無くインターンだけなら「インターン」
          const main = [...new Set(offers.filter((o) => String(o.offer_category) === "2").map((o) => yy(o.entry_year)).filter(Boolean))].sort().reverse();
          const other = [...new Set(offers.flatMap((o) => o.target_year_for_intern || []).map(yy).filter(Boolean))].sort().reverse();
          const onlyIntern = !main.length && offers.every((o) => String(o.offer_category) === "3");
          const grad = main.length ? main.join(",") : onlyIntern ? "インターン" : other.join(",");
          yield { name: c.company_name, url: `https://acaric.jp/company-search/detail/${c.company_id}`, key: String(c.company_id), web: c.company_url || "", grad };
        }
      }
    },
  };
})();

// ==== techoffer ====
ADAPTERS["techoffer"] = (() => {
  // TECH OFFER：企業がスカウトを送る逆求人型。「企業を探す」画面（app.techoffer.jp/companies）が呼んでいる公開 API
  //   （api.techoffer.jp/cuser/fetch?page_index=N）が、ログイン無しで利用企業を1ページ30社ずつ返す（2026-11 実測 26ページ・約780社）。
  //   スカウトを送る側の一覧なので grad は「利用企業」。都道府県・電話・公式サイトは一覧に無い。
  //   ただし api.techoffer.jp の robots.txt は 403（API の門番が「認証が無い」と返すだけで、遮断の意図かは分からない）。
  //   fetch.js は robots.txt が 401/403 のとき止める決まりなので、いまは none にしている。読み方は下に残してあり、kind を "list" に戻せば動く
  const API = "https://api.techoffer.jp/cuser/fetch";

  return {
    // api.techoffer.jp の robots.txt は AWS API Gateway の「道が無い」403 なので、robots が無いのと同じ扱い（fetch.js）で読める
    id: "techoffer", kind: "list",
    reason: "",
    how: "企業一覧の公開 API を30社ずつ全ページ読む", expect: 770, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (let page = 1, last = 1; page <= last && page <= 100; page++) {
        const j = await ctx.getJson(`${API}?page_index=${page}`);
        const r = j && j.result; if (!r || !Array.isArray(r.data)) break;
        last = r.totalPage || page;
        for (const c of r.data) {
          if (!c || !c.name) continue;
          yield { name: c.name, url: `https://app.techoffer.jp/companies/${c.id}`, key: String(c.id), grad: "利用企業" };
        }
      }
    },
  };
})();

// ==== rikeimatch ====
ADAPTERS["rikeimatch"] = (() => {
  // リケイマッチ（https://rikeimatch.com/ と確認、2026-11）：理系学部生向けの逆求人型。
  //   画面は JS だけで描く作りで、企業一覧のページが無い（道筋は company/:id・jobs/:id だけ）。
  //   サイトマップもトップ・記事など5件だけで、会社や求人のページは載っていない。データは api.rikeimatch.com（GraphQL）からログインした学生向けに出る
  return {
    id: "rikeimatch", kind: "none",
    reason: "逆求人型で企業一覧のページが無い（JS だけの画面で、会社・求人はログインした学生にだけ出る。サイトマップにも載っていない）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== supporterz ====
ADAPTERS["supporterz"] = (() => {
  // サポーターズ：エンジニア志望の新卒向け（イベント・スカウト）。「企業一覧」画面が呼んでいる公開 API を使う：
  //   company.api.supporterz.jp/companies/visible-pages で企業ページを公開している会社の ID が全部取れ（2026-11 実測 236社）、
  //   /companies/page-summaries に ID をまとめて POST すると社名が返る（ログイン無しで読める。api 側に robots.txt は無い）。
  //   イベントのページ（サイトマップに約4,700件）は過去分も混ざり1件ずつ開く必要があるので使わない。
  //   企業ページを持つ＝サポーターズを使って新卒採用をしている会社なので grad は「利用企業」。都道府県・電話・公式サイトは返らない
  const API = "https://company.api.supporterz.jp/companies";

  return {
    id: "supporterz", kind: "list", how: "企業一覧の公開 API（ID 一覧→50社ずつ社名）を読む", expect: 236, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const v = await ctx.getJson(API + "/visible-pages");
      const ids = (v && v.companyUuids) || [];
      ctx.log(`サポーターズ：企業ページ ${ids.length}社`);
      for (let i = 0; i < ids.length; i += 50) {
        const r = await ctx.get(API + "/page-summaries", { method: "POST", body: JSON.stringify({ companyUuids: ids.slice(i, i + 50) }), headers: { "Content-Type": "application/json" } });
        if (r.status !== 200) continue;
        let j; try { j = JSON.parse(r.text); } catch { continue; }
        for (const c of j.companyPageSummaries || []) {
          if (!c || !c.name) continue;
          yield { name: c.name, url: `https://talent.supporterz.jp/companies/${c.companyUuid}/`, key: c.companyUuid, grad: "利用企業" };
        }
      }
    },
  };
})();

// ==== paiza ====
ADAPTERS["paiza"] = (() => {
  // paiza新卒：新卒の求人一覧（/student/job_offers?page=N）の HTML に、画面用の JSON（js-react-data-…）が埋め込まれていて、
  //   会社ごとに20社ずつ、社名・勤務地・対象の卒年が入っている（2026-11 実測 本選考 368社・672求人＝19ページ、インターン 50社＝3ページ）。
  //   paiza は中途（/career）と混ざるので、新卒の /student の一覧だけを読む。本選考を先に読み、インターンだけの会社は後から足す

  const B = "https://paiza.jp/student";
  const yy = (s) => { const m = String(s || "").match(/20(\d\d)年卒/); return m ? m[1] + "卒" : ""; };

  function parse(html) {
    const m = html.match(/<script id='js-react-data-[^']*' type='application\/json'>([\s\S]*?)<\/script>/);
    if (!m) return null; try { return JSON.parse(m[1]).searchResult || null; } catch { return null; }
  }
  return {
    id: "paiza", kind: "list", how: "新卒の求人一覧・インターン一覧の埋め込み JSON を全ページ読む", expect: 380, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (const kind of ["job_offers", "interns"]) {
        for (let page = 1, last = 1; page <= last && page <= 60; page++) {
          const html = await ctx.getText(`${B}/${kind}${page > 1 ? "?page=" + page : ""}`); if (!html) break;
          const r = parse(html); if (!r || !Array.isArray(r.jobOffersByRecruiters)) break;
          last = Math.ceil((r.totalJobOffersByRecruitersCount || 0) / 20) || page;
          for (const g of r.jobOffersByRecruiters) {
            const main = g.mainJobOffer || {}; const rc = main.recruiter || {};
            if (!rc.name) continue;
            const years = [...new Set([main, ...(g.subJobOffers || [])].map((o) => yy(o.newGraduatesTargetYear)).filter(Boolean))].sort().reverse();
            yield { name: rc.name, url: `${B}/job_offers/${main.id}`, key: String(rc.id || rc.name), pref: prefOf(main.prefecture),
              grad: kind === "interns" ? "インターン" : years.join(",") };
          }
        }
      }
    },
  };
})();

// ==== rookie-levtech ====
ADAPTERS["rookie-levtech"] = (() => {
  // レバテックルーキー：新卒ITエンジニア向け。企業一覧（/company/、/company/p2/ …）が素の HTML で1ページ40社ずつ出る
  //   （2026-11 実測「240件」＝6ページ）。社名はカードのリンクの aria-label にある。
  //   カードの札（本選考受付中・インターン受付中・イベント受付中）で募集の種類が分かるが、卒年は書かれていない。
  //   Nuxt の中身（/_ltr-nuxt/）は robots.txt で禁止なので HTML だけを読む。都道府県・電話・公式サイトは一覧に無い

  const B = "https://rookie.levtech.jp/company/";
  return {
    id: "rookie-levtech", kind: "list", how: "企業一覧の HTML を全ページ読む", expect: 240, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (let page = 1, last = 1; page <= last && page <= 50; page++) {
        const html = await ctx.getText(page === 1 ? B : `${B}p${page}/`); if (!html) break;
        const total = +((stripTags(html).match(/企業一覧\s*([\d,]+)\s*件/) || [])[1] || "0").replace(/,/g, "");
        last = Math.ceil(total / 40) || page;
        // 一覧のカードだけ拾う（上の「おすすめ」カルーセルは companyLink を使っていない）。札はそのカードの中、リンクの手前にある
        const re = /<a href="\/company\/detail\/(\d+)\/?" class="companyLink"[^>]*aria-label="([^"]*)"/g;
        let prev = 0, n = 0;
        for (const m of html.matchAll(re)) {
          const seg = html.slice(prev, m.index); prev = m.index + m[0].length; n++;
          const chips = [...seg.slice(seg.lastIndexOf("companyCard")).matchAll(/basicChip[^>]*>([^<]*)/g)].map((c) => c[1].trim());
          const onlyIntern = chips.includes("インターン受付中") && !chips.includes("本選考受付中");
          yield { name: stripTags(m[2]), url: `${B}detail/${m[1]}/`, key: m[1], grad: onlyIntern ? "インターン" : "" };
        }
        if (!n) break;
      }
    },
  };
})();

// ==== engineer-shukatsu ====
ADAPTERS["engineer-shukatsu"] = (() => {
  // エンジニア就活：catalog の URL（www.engineer-shukatsu.jp）も www 無し・.com もドメインが DNS に無い（2026-11 確認）。
  //   閉鎖したか URL 違いで、名前から公式サイトを推測しても見つからなかった
  return {
    id: "engineer-shukatsu", kind: "none",
    reason: "公式サイトが確かめられない（www.engineer-shukatsu.jp も engineer-shukatsu.jp もドメインが存在しない。閉鎖か URL 違い）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== unison-career ====
ADAPTERS["unison-career"] = (() => {
  // ユニゾンキャリア就活：catalog の unison-career.com は DNS にサイトが無い。本体らしい unison-career.jp は Cloudflare の確認画面（403）が出て、
  //   素の HTTP では中身を読めない（2026-11 確認）。新卒向けはエージェント型で、企業一覧が外に出ている形跡も無い
  return {
    id: "unison-career", kind: "none",
    reason: "サイトが機械の取得を止めている（unison-career.com は DNS に無く、本体の unison-career.jp は Cloudflare が 403 を返す）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== careerselect ====
ADAPTERS["careerselect"] = (() => {
  // キャリアセレクト：エンジニア学生向けのスカウト・エージェント型。企業一覧のページが無い（/companies/ は 404、企業側の /clients/・/scouts/ は robots.txt で禁止）。
  //   トップの導入企業ロゴは16社だけで全体を表さない。イベント一覧（/event-offers/）は募集中が数件で、社名は題名の自由記述（【社名】など）に混ざるだけ
  return {
    id: "careerselect", kind: "none",
    reason: "企業一覧が無い（導入企業は一部のロゴのみ・16社。イベントは数件で社名が題名の自由記述に混ざるだけ）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== clutch-digmee ====
ADAPTERS["clutch-digmee"] = (() => {
  // CLUTCH（旧digmee）：LINE で企業・選考会の情報を届けるエージェント型。サイトは紹介ページだけで、企業一覧も導入企業のロゴも無い。
  //   しかも https の証明書が 2024-10-25 で切れたまま（2026-11 確認）で、サーバーからは正規の手順でつなげない（http も https へ転送される）
  return {
    id: "clutch-digmee", kind: "none",
    reason: "企業一覧が無い（LINE で紹介するエージェント型。サイトは紹介ページだけ）。しかもサイトの証明書が 2024-10 で切れていて読めない",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== sponavi ====
ADAPTERS["sponavi"] = (() => {
  // スポナビ（スポーツフィールド）：catalog の sponavi.com は https が動かず、http も 403（閉じている）。新卒の本体は job.sponavi.com/2028/（運営会社のサイトから確認、2026-11）。
  //   そこでも企業検索・求人は会員登録・ログインの先で、トップの企業ロゴは alt が画像のファイル名だけ（社名が読めない）。イベントのページにも参加企業の名前は無い
  return {
    id: "sponavi", kind: "none",
    reason: "企業一覧はログインした会員向け（新卒は job.sponavi.com/2028/。トップの導入企業ロゴは社名の無い画像だけ。sponavi.com 自体は閉じている）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== career-sponavi ====
ADAPTERS["career-sponavi"] = (() => {
  // スポナビキャリア：題名のとおり「体育会・アスリート・スポーツ経験者のための転職サービス」（2026-11 確認）。
  //   新卒は同じ会社のスポナビ（job.sponavi.com）の担当で、ここに新卒の掲載は無い
  return {
    id: "career-sponavi", kind: "none",
    reason: "中途の転職サービスで新卒の掲載ではない（体育会・アスリート向けの転職。新卒はスポナビ job.sponavi.com が担当）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== a-cial ====
ADAPTERS["a-cial"] = (() => {
  // アスリートエージェント：www.a-cial.com は robots.txt もトップページも 403 Forbidden（XSERVER の拒否画面、2026-11 確認）。
  //   fetch.js の決まり（robots.txt が 401/403 なら止める）により読まない。エージェント型で、公開の企業一覧がある形跡も無い
  return {
    id: "a-cial", kind: "none",
    reason: "robots.txt もトップも 403 を返し、サイトが機械の取得を止めている",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== asplanning ====
ADAPTERS["asplanning"] = (() => {
  // アスプラ：catalog の www.asplanning.co.jp はドメインが無い。名前から探した公式は https://asupura.com/（運営 株式会社ASPLA、2026-11 確認）。
  //   体育会学生だけのメンバー制で、合同説明会・企業説明会の参加企業や求人はログインしないと見られない。トップに導入企業のロゴも無い
  return {
    id: "asplanning", kind: "none",
    reason: "企業・イベントの中身は会員だけが見られる（公式は asupura.com。catalog の asplanning.co.jp はドメインが無い）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== spojoba ====
ADAPTERS["spojoba"] = (() => {
  // スポジョバ：スポーツ業界の求人サイト（中途・アルバイトが中心）。求人一覧に「新卒」の絞り込み（recommended_point=14）があり、
  //   その一覧（1ページ25件、2026-11 実測 53件＝3ページ、法人にまとめて約20社）だけを読む。一覧のカードには施設名・ブランド名しか出ないので、
  //   1求人1ページを開き、構造化データ（JobPosting の hiringOrganization）から法人名、「本社所在地」から都道府県を読む。
  //   卒年は求人の題名に【27卒・28卒】のように書いてあるときだけ入れる。公式サイトは sameAs が媒体の外を指すときだけ。電話は載っていない

  const B = "https://spojoba.com";
  const Q = "search%5Brecommended_point%5D%5B14%5D=14";
  return {
    id: "spojoba", kind: "list", how: "「新卒」で絞った求人一覧から求人ページを開いて法人名を読む", expect: 20, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const jobs = [];
      for (let page = 1; page <= 20; page++) {
        const html = await ctx.getText(`${B}/job_offer?${page > 1 ? `page=${page}&` : ""}${Q}`); if (!html) break;
        const ids = [...html.matchAll(/id=job_offer_(\d+)>/g)].map((m) => m[1]);
        if (!ids.length) break;
        for (const id of ids) if (!jobs.includes(id)) jobs.push(id);
        if (!html.includes(`page=${page + 1}&amp;${Q}`)) break;   // 次のページへのリンクが無ければ終わり
      }
      ctx.log(`スポジョバ：新卒の求人 ${jobs.length}件`);
      for (const id of jobs) {
        const url = `${B}/job_offer/${id}`;
        const html = await ctx.getText(url); if (!html) continue;
        const org = html.match(/"hiringOrganization":\{[^}]*?"name":"([^"]+)"(?:,"sameAs":"([^"]+)")?/);
        if (!org) continue;
        const text = stripTags(html); const i = text.indexOf("本社所在地");
        const title = stripTags((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "");
        const years = [...new Set([...title.matchAll(/(\d\d)卒/g)].map((m) => m[1] + "卒"))].sort().reverse();
        let name = org[1]; try { name = JSON.parse(`"${org[1]}"`); } catch {}   // \u 書きの文字を戻す
        // sameAs は媒体の企業ページのことも、会社の公式サイトのこともある
        const same = org[2] || ""; const own = /^https?:\/\/(www\.)?spojoba\.com\//.test(same);
        yield { name, url: own ? same : url, key: name.replace(/\s+/g, ""), web: same && !own ? same : "", pref: i >= 0 ? prefOf(text.slice(i, i + 60)) : "", grad: years.join(",") };
      }
    },
  };
})();

// ==== athlete-career ====
ADAPTERS["athlete-career"] = (() => {
  // マイナビアスリートキャリア：athlete-career.mynavi.jp は「『マイナビアスリートキャリア』サービス終了のお知らせ」（www.mynavi.jp/topics/post_47878.html）へ転送される（2026-11 確認）
  return {
    id: "athlete-career", kind: "none",
    reason: "サービスが終了している（athlete-career.mynavi.jp はマイナビの「サービス終了のお知らせ」へ転送される）",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== spochoku ====
ADAPTERS["spochoku"] = (() => {
  // スポチョク：カタログに URL が無く、名前から考えられる公式サイト（spochoku.jp・spochoku.com・spo-choku.com など）はどれも名前解決できず、実在を確かめられなかった（2026-11-30）。
  return {
    id: "spochoku", kind: "none",
    reason: "公式サイトの URL が分からない（名前から推測した spochoku.jp・spochoku.com などはどれも存在しない）。URL が分かれば調べ直す",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== taiikukainavi ====
ADAPTERS["taiikukainavi"] = (() => {
  // 体育会ナビ：カタログに URL が無く、名前から考えられる公式サイト（taiikukai-navi.jp・taiikukainavi.com・taiiku-navi.jp など）はどれも名前解決できず、実在を確かめられなかった（2026-11-30）。
  //   体育会学生向けで実在が確かめられたのはスポーツフィールドの「スポナビ」（job.sponavi.com）だが、別の媒体なので使わない。
  return {
    id: "taiikukainavi", kind: "none",
    reason: "公式サイトの URL が分からない（名前から推測した taiikukai-navi.jp・taiikukainavi.com などはどれも存在しない）。URL が分かれば調べ直す",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== csparkcareer ====
ADAPTERS["csparkcareer"] = (() => {
  // CSParkCareer：カタログに URL が無く、名前から考えられる公式サイト（cspark.jp・csparkcareer.com・cspark-career.com など）はどれも名前解決できず、実在を確かめられなかった（2026-11-30）。
  return {
    id: "csparkcareer", kind: "none",
    reason: "公式サイトの URL が分からない（名前から推測した cspark.jp・csparkcareer.com などはどれも存在しない）。URL が分かれば調べ直す",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== gaishishukatsu ====
ADAPTERS["gaishishukatsu"] = (() => {
  // 外資就活ドットコム：robots.txt に載っているサイトマップの sitemap_recruitng_info.xml に、いま出ている募集（/recruiting_info/view/{id}）が
  //   全部ある（2026-11 実測 187件。/recruiting_info/archives/ は締め切った過去の募集なので読まない）。
  //   募集一覧の画面（/recruiting_info）は30件しか出ず、ページ送りも並びが毎回変わるので使えない。
  //   募集ページの __NEXT_DATA__ に、出している会社（companies）・対象の卒年（targetYear）・種類（本選考／インターン／イベント）・掲載終了日が入っている。
  //   1社が何件も募集を出しているので、会社の数は募集の数より少ない（約100社）。社名は媒体の表記（「三菱商事」「アクセンチュア」など株式会社なし）のまま。
  //   sitemap_company.xml の会社ページ（約780社）は過去に載っていた会社も含むので使わない。
  const B = "https://gaishishukatsu.com";
  return {
    id: "gaishishukatsu", kind: "list", how: "サイトマップの募集ページ（recruiting_info/view）を読み、出している会社を取る", expect: 100, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const ids = new Set();
      for await (const loc of ctx.sitemap(B + "/sitemap/sitemap_index.xml", { childFilter: (u) => /recruitng_info|recruiting_info/.test(u) })) {
        const m = loc.match(/recruiting_info\/view\/(\d+)$/); if (m) ids.add(m[1]);
      }
      ctx.log(`外資就活：サイトマップに募集 ${ids.size}件`);
      const now = Date.now();
      for (const id of ids) {
        const url = `${B}/recruiting_info/view/${id}`;
        const html = await ctx.getText(url); if (!html) continue;
        const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/); if (!m) continue;
        let d; try { d = JSON.parse(m[1]).props.pageProps.recruitmentDetail; } catch { continue; }
        if (!d || !Array.isArray(d.companies)) continue;
        if (d.displayEndAt && Date.parse(d.displayEndAt) < now) continue;   // 掲載が終わった募集は数えない
        const yy = d.targetYear ? String(d.targetYear % 100).padStart(2, "0") + "卒" : "";
        const grad = d.type === "intern" ? "インターン" : yy;
        for (const c of d.companies) {
          if (!c || !c.name) continue;
          // 「ディーバ（エンジニア）」のように職種の枠を後ろに付けた名前は、職種の部分を外す（「フューチャー（フューチャーアーキテクト）」のような社名の言い換えは残す）
          const name = c.name.replace(/\s*[（(][^（）()]*(職|エンジニア|部門|コース|採用|志望|デザイナー)[^（）()]*[）)]\s*$/, "").trim();
          yield { name, url: `${B}/company/${c.id}`, key: String(c.id), grad };
        }
      }
    },
  };
})();

// ==== goodfind ====
ADAPTERS["goodfind"] = (() => {
  // Goodfind（運営 スローガン）：卒年ごとのサイト（/2027・/2028・/2029）に、審査を通った「厳選企業」の一覧（/{年}/company/navi）と、
  //   本選考エントリー（/{年}/category/entry）・短期インターン（/{年}/category/internship/short）の一覧がある。
  //   どれも画面の中の window.__NUXT__ に載っている企業（company:{id,logo_url,name}）を読めば社名が取れる（1ページで全件、ページ送りなし）。
  //   2026-11 実測：28卒 厳選企業15社・本選考エントリー67件、27卒 厳選企業5社。重なりを除いて80社ほど。
  //   運営のスローガン（Goodfind 自身の枠）は除く。/{年}/search や /{年}/api は robots.txt で禁止なので使わない。
  const B = "https://www.goodfind.jp";
  const SELF = /^(スローガン|Goodfind)$/;
  return {
    id: "goodfind", kind: "list", how: "卒年ごとの厳選企業・本選考エントリー・短期インターンの一覧ページの __NUXT__ から社名を取る", expect: 80, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const now = new Date(); const base = now.getFullYear() + (now.getMonth() >= 3 ? 1 : 0);   // 4月を過ぎたら翌年卒からが「いまの就活生」
      for (const year of [base, base + 1, base + 2]) {
        const yy = String(year % 100) + "卒";
        for (const [path, kind] of [["company/navi", yy], ["category/entry", yy], ["category/internship/short", "インターン"]]) {
          let html = "";
          try { html = await ctx.getText(`${B}/${year}/${path}`); } catch (e) { ctx.log(`Goodfind ${year}/${path}：${e.message}`); continue; }
          if (!html) continue;
          // __NUXT__ の中は「company:{id:5343,logo_url:"…",name:"アーラリンク"}」の形。名前が変数に置き換わっている（何度も出る）ものは、ほかの箇所で文字のまま出るので拾える
          for (const m of html.matchAll(/company:\{id:(\d+),logo_url:(?:"[^"]*"|[A-Za-z_$]+),name:"([^"]+)"/g)) {
            const name = JSON.parse(`"${m[2]}"`).replace(/\s*[（(]旧[：:][^）)]*[）)]\s*/g, "").trim();
            if (!name || SELF.test(name)) continue;
            yield { name, url: `${B}/${year}/company/navi`, key: m[1], grad: kind };
          }
        }
      }
    },
  };
})();

// ==== factlogic ====
ADAPTERS["factlogic"] = (() => {
  // FactLogic（運営 スローガン）：2026-11-30 の調査時、factlogic.jp は robots.txt もトップも 503「【緊急】システムメンテナンス実施のお知らせ」を返していて、
  //   中身を確かめられなかった（fetch.js も robots.txt が 5xx のときは止める）。メンテナンスが明けたら調べ直して list にする
  return {
    id: "factlogic", kind: "none",
    reason: "調査時にサイト全体が緊急メンテナンス中（503）で、掲載企業の読み方を確かめられなかった。明けたら調べ直す",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== nurse-mynavi ====
ADAPTERS["nurse-mynavi"] = (() => {
  // マイナビ看護学生（看護学生向けの新卒就職サイト）：robots.txt が厳しい。Crawl-delay 120 秒、「?」の付いた URL は全部禁止なので
  //   病院検索（/student/hospitals/search_list?…）は使えない。robots に載っているサイトマップの sitemap_02.xml に
  //   病院ページ /student/hospitals/outline/{id} が全部ある（2026-11 実測 1,962件）ので、それを1件ずつ読む。
  //   120 秒おきに1件なので全部開くと1周に約65時間かかる。前に読んだ病院は開かず、新しい病院だけ1回120件（4時間）まで開く（known.js）。
  //   病院の名前で載っていて法人名の欄は無いので、「病院名」の欄（無ければ title の【】の中）をそのまま社名にする。

  const B = "https://nurse.mynavi.jp";
  // 表の「<th>ラベル</th><td>値</td>」から値を取る
  function cell(html, label) {
    const m = html.match(new RegExp(`<th[^>]*>${label}</th>\\s*<td[^>]*>([\\s\\S]*?)</td>`));
    return m ? stripTags(m[1]) : "";
  }
  return {
    lane: "slow", id: "nurse-mynavi", kind: "list", how: "サイトマップの病院ページ（/student/hospitals/outline/{id}）に載っている病院を掲載中とみなす。新しい病院だけ開いて名前を読む（Crawl-delay 120 秒・1回120件まで）", expect: 1950, delayMs: 120000, everyDays: 1,
    async *list(ctx) {
      const ids = new Set();
      for await (const loc of ctx.sitemap(B + "/sitemap.xml", { childFilter: (u) => /sitemap_02\.xml/.test(u) })) {
        const m = loc.match(/\/student\/hospitals\/outline\/(\d+)\/?$/); if (m) ids.add(m[1]);
      }
      ctx.log(`マイナビ看護学生：サイトマップに ${ids.size}件`);
      yield* knownFirst(ctx, [...ids], { limit: 120, label: "マイナビ看護学生：", open: async (id) => {
        const url = `${B}/student/hospitals/outline/${id}`;
        const html = await ctx.getText(url); if (!html) return null;
        const title = stripTags((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "");
        const name = cell(html, "病院名") || ((title.match(/^【([^】]+)】/) || [])[1] || "");
        if (!name) return null;
        const text = stripTags(html);
        const phone = (text.match(/TEL[：:]\s*(0\d{1,4}-\d{1,4}-\d{3,4})/) || [])[1] || "";
        const web = (html.match(/<th[^>]*>URL<\/th>\s*<td>[\s\S]*?<a href="(https?:\/\/[^"]+)"/) || [])[1] || "";
        return { name, url, pref: prefOf(cell(html, "住所")), phone, web };
      } });
    },
  };
})();

// ==== mynavi-iryofukushi ====
ADAPTERS["mynavi-iryofukushi"] = (() => {
  // マイナビ医療福祉キャリア：医療・介護・保育などの転職（中途）求人サイトで、新卒の求人を絞る条件が無い
  //   （雇用形態・特徴の絞り込みにも「新卒」は無く、新卒は別サービス（マイナビ看護学生・新卒紹介）へ案内している。2026-11-30 確認）。
  return {
    id: "mynavi-iryofukushi", kind: "none",
    reason: "中途（転職）向けの求人サイトで、新卒の掲載だけを取り出す方法が無い",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== fukushi-work ====
ADAPTERS["fukushi-work"] = (() => {
  // 福祉のお仕事（福祉人材センター）：求人の大半は新卒以外。求人検索には「新卒学生の応募が可能な求人のみ」の絞り込みがあるが、
  //   検索のあるサーバー（www1.fukushi-work.jp）の robots.txt が 403（閉じられている）で許可を確かめられないうえ、検索はセッション付きのフォーム送信なので読まない（2026-11-30 確認）。
  return {
    id: "fukushi-work", kind: "none",
    reason: "新卒の絞り込みはあるが、検索のある www1.fukushi-work.jp の robots.txt が 403 で許可を確かめられず、検索もフォーム送信でしか動かない",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== nursesenka ====
ADAPTERS["nursesenka"] = (() => {
  // ナース専科就職ナビ：いまの名前は「ナース専科 就職」（https://recruit.nurse-senka.com/、看護学生向けの新卒就職サイト）。
  //   病院検索の結果（/establishment?…）は robots.txt で禁止なので、robots に載っているサイトマップ（sitemap_hospitals.xml）から
  //   病院ページ /establishment/{コード} を列挙して1件ずつ読む（2026-11 実測 1,160件）。robots の Crawl-Delay が 5 秒なので、1周およそ1時間半。
  //   病院・施設の名前で載っているので、「開設者」が法人なら法人名を、無ければ見出しの名前の頭の法人名を、それも無ければ施設名を社名にする
  //   （開設者の欄には院長の個人名が入っている病院もあるので、法人らしい名前のときだけ使う）

  const B = "https://recruit.nurse-senka.com";
  const CORP = /(法人|会社|機構|組合|財団|社団|協会|赤十字|共済|連合会|大学|学園|事業団)/;
  const PUBLIC = /^.{1,8}(都|道|府|県|市|町|村)$/;
  // 「◯◯の欄」の中身を取る（ラベルの div のすぐ後ろの whitespace-pre-line の div に値が入っている）
  function field(html, label) {
    const i = html.indexOf(`>${label}</div>`); if (i < 0) return "";
    const m = html.slice(i, i + 800).match(/pre-line break-words">([\s\S]*?)<\/div>/);
    return m ? stripTags(m[1]) : "";
  }
  return {
    lane: "slow", id: "nursesenka", kind: "list", how: "サイトマップの病院ページ（/establishment/{コード}）を1件ずつ読む（Crawl-Delay 5秒）", expect: 1150, delayMs: 5000, everyDays: 7,
    async *list(ctx) {
      const codes = new Set();
      for await (const loc of ctx.sitemap(B + "/sitemap/sitemap_hospitals.xml")) { const m = loc.match(/\/establishment\/([A-Za-z0-9=]+)$/); if (m) codes.add(m[1]); }
      ctx.log(`ナース専科 就職：サイトマップに ${codes.size}件`);
      for (const code of codes) {
        const url = `${B}/establishment/${code}`;
        const html = await ctx.getText(url); if (!html) continue;
        const title = stripTags((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "");
        const facility = title.replace(/の看護師新卒[\s\S]*$/, "").replace(/[|｜][\s\S]*$/, "").trim();
        if (!facility || facility === title) continue;   // 病院ページの形でなければ（閉じたページなど）飛ばす
        const owner = field(html, "開設者").replace(/\s*(理事長|代表理事|会長|管理者)\s*$/, "").trim();
        const head = facility.split(/\s+/)[0];
        const name = (owner && (CORP.test(owner) || PUBLIC.test(owner))) ? owner : (head !== facility && CORP.test(head) ? head : facility);
        const text = stripTags(html);
        const phone = (text.match(/電話番号：\s*(0\d{1,4}-\d{1,4}-\d{3,4})/) || [])[1] || "";
        const web = ((html.match(/href="(https?:\/\/[^"]+)"[^>]*>\s*<span[^>]*>\s*病院の公式HPへ/) || [])[1] || "");
        yield { name, url, key: code, pref: prefOf(field(html, "所在地") || text.slice(text.indexOf("所在地"), text.indexOf("所在地") + 60)), phone, web };
      }
    },
  };
})();

// ==== massnavi ====
ADAPTERS["massnavi"] = (() => {
  // マスナビ：www.massnavi.com は、どのページも宣伝会議の「AdverTimes. for Students」（アドタイの学生向け特集＝記事のページ）に転送される。
  //   マスナビとしての掲載企業の一覧はもう無い（2026-11-30 確認）。
  return {
    id: "massnavi", kind: "none",
    reason: "サイトが閉じられ、アドタイの学生向け記事ページ（advertimes.com/special/forstudents/）に統合されていて、掲載企業の一覧が無い",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== vivivit ====
ADAPTERS["vivivit"] = (() => {
  // ViViViT：画面はすべて JS（Angular）で作られている。画面が呼ぶ API（api.vivivit.com/api/v2）は、企業（organizations）がログインしないと 401、
  //   求人（job_postings）は企業 ID を指定しないと返らず、求人ページもログインを求める。新卒の求人だけを外から一覧にする方法が無い（2026-11-30 確認）。
  return {
    id: "vivivit", kind: "none",
    reason: "画面が JS だけで作られ、企業・求人の一覧を返す API はログインが必要",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== job-cinra ====
ADAPTERS["job-cinra"] = (() => {
  // CINRA.JOB：クリエイティブ職の求人サイトで、ほとんどは中途の求人。画面（Nuxt）が呼んでいる WordPress の公開 API
  //   /wp-json/wp/v2/job?tag=new-graduate（画面の「新卒」タグの絞り込みと同じ。robots.txt は無い＝決まりなし）で、新卒タグの付いた求人が全部取れる
  //   （2026-11 実測 98件・1回100件ずつ）。ただしこのタグは「新卒も可」の中途求人やアルバイトも含むので、
  //   求人の雇用形態の欄（acf.current_job.employ_type、例「正社員（新卒・中途）」）に「新卒」と書いてあるものだけを新卒の募集として数える
  //   （実測 26件・13社）。社名は求人の抜粋（excerpt）に入っている。

  const B = "https://job.cinra.net";
  return {
    id: "job-cinra", kind: "list", how: "WordPress の公開 API で新卒タグの求人を取り、雇用形態に「新卒」とある求人の会社だけ返す", expect: 13, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (let page = 1; page <= 20; page++) {
        const r = await ctx.get(`${B}/wp-json/wp/v2/job?tag=new-graduate&page=${page}&per_page=100&view=archive`, { accept: "application/json" });
        if (r.status !== 200) break;   // ページを越えると 400 が返る
        let jobs; try { jobs = JSON.parse(r.text); } catch { break; }
        if (!Array.isArray(jobs) || !jobs.length) break;
        for (const j of jobs) {
          const cur = (j.acf && j.acf.current_job) || {};
          if (cur.is_show === false) continue;
          if (!/新卒/.test(stripTags(cur.employ_type || "") + " " + stripTags(cur.job_memo || "") + " " + stripTags((j.title && j.title.rendered) || ""))) continue;
          // 「株式会社パルコ（ACROSS編集）」のような後ろの添え書きは外す
          const name = stripTags((j.excerpt && j.excerpt.rendered) || "").replace(/\s*[（(][^（）()]*[）)]\s*$/, "").trim();
          const slug = ((j.link || "").match(/^\/job\/([^/]+)\//) || [])[1] || "";
          const area = ((j.area || [])[0] || {}).name || "";
          yield { name, url: slug ? `${B}/company/${slug}/` : B + (j.link || ""), key: String(j.parent || slug || name), pref: area ? (PREFS.find((p) => p.startsWith(area)) || "") : "", grad: "" };
        }
        const total = Number(r.headers && r.headers.get && r.headers.get("x-wp-totalpages")) || 0;
        if (total && page >= total) break;
      }
    },
  };
})();

// ==== kurihakunavi ====
ADAPTERS["kurihakunavi"] = (() => {
  // クリ博ナビ：いまは「クリ博ダイレクト」（https://www.kurihaku.jp/direct/、運営 デジタルスケープ）に変わっている。
  //   ゲーム・CG・Web のクリエイター職に絞った新卒向けのスカウト型サービスで、企業検索（/direct/company/search/）を
  //   条件なしで開くと利用企業が10社ずつ全部出る（2026-11 実測 13件・2ページ、うち選考会の枠2件を除いて11社）。社名と本社の都道府県は一覧だけで取れる。
  //   運営会社が出している「オンライン選考会」の枠（運営：株式会社デジタルスケープ）は企業ではないので外す。

  const B = "https://www.kurihaku.jp/direct/company/search/";
  return {
    id: "kurihakunavi", kind: "list", how: "クリ博ダイレクトの企業検索（条件なし）を1ページ10社ずつ読む", expect: 11, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (let page = 1; page <= 30; page++) {
        const html = await ctx.getText(page === 1 ? B : `${B}?page=${page}`); if (!html) break;
        const blocks = html.split('<li class="offerList__item">').slice(1);
        if (!blocks.length) break;
        for (const b of blocks) {
          const m = b.match(/company\/detail\/(\d+)\//); const t = b.match(/<h2 class="offerList__title">([\s\S]*?)<\/h2>/);
          if (!m || !t) continue;
          const raw = stripTags(t[1]);
          if (/運営：|選考会/.test(raw)) continue;
          // 「（任天堂グループ）」「（3D東京/大阪スタジオ）」のような後ろの添え書きは社名ではないので外す
          const name = raw.replace(/\s*[（(][^（）()]*[）)]\s*$/, "").trim();
          const at = b.indexOf("本社所在地");
          yield { name, url: `https://www.kurihaku.jp/direct/company/detail/${m[1]}/`, key: m[1], pref: at >= 0 ? prefOf(stripTags(b.slice(at, at + 200))) : "", grad: "利用企業" };
        }
        if (!html.includes(`?page=${page + 1}"`)) break;
      }
    },
  };
})();

// ==== careerforum ====
ADAPTERS["careerforum"] = (() => {
  // CFN（キャリアフォーラム）：参加企業リスト（/ja/company_list/・/ja/event/{開催地}/companylist/）は Next.js の画面が読み込み後に取り寄せていて、
  //   HTML には社名が入っていない。サイトマップも無く（/sitemap.xml は 404）、取り寄せ先の公開 API も画面の JS から見つけられなかった（2026-11-30 確認、robots.txt は無い）。
  return {
    id: "careerforum", kind: "none",
    reason: "参加企業の一覧は JS が読み込み後に取り寄せていて HTML に無く、素の HTTP で読める API・サイトマップが見つからない",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== global-mynavi ====
ADAPTERS["global-mynavi"] = (() => {
  // マイナビ国際派就職（留学生・バイリンガル向けの新卒就職サイト）：robots.txt が厳しい。
  //   Crawl-delay 120 秒、「?」の付いた URL は全部禁止、/company も禁止。企業の検索結果は /member/companies/search_list/industries/{業種番号をドットでつなぐ}
  //   で「?」なしで開けるが、2ページ目からは ?page=2 になって禁止なので、1ページ（20社）に収まるよう業種を分けて開く。
  //   トップ画面の業種のまとまり（7つ）で開き、20社を超えたまとまりだけ業種1つずつに分けて開き直す（2026-11 実測 全業種で31社。製造業のまとまり（業種1〜10）が21社で分け直しになるので、1周で17ページ・約35分）。
  //   社名・本社の住所は検索結果だけで取れる。名前の頭の「【CIJ KOREA Seoul】」（合同説明会の枠の名前）は外し、(株) は株式会社に直す。

  const B = "https://global.mynavi.jp/member/companies/search_list/industries/";
  const GROUPS = ["1.2.3.4.5.6.7.8.9.10", "11", "12.13", "14.15.16", "17.18.19.22.23.24.25.26.27.28.30.31.32", "20.21", "29"];
  const PER_PAGE = 20;
  function fixName(s) {
    let n = stripTags(s).replace(/^(【[^】]*】\s*)+/, "").replace(/\(株\)|（株）/g, "株式会社").replace(/\(有\)|（有）/g, "有限会社").replace(/\s+/g, " ").trim();
    // 「住吉グループ【住吉工業株式会社、他2社】」はかっこの中が社名、「A株式会社 / B株式会社」は先頭の会社、「（旧◯◯）」は外す
    const inner = n.match(/【([^】、]*(株式会社|有限会社)[^】、]*)[、】]/); if (inner) n = inner[1];
    return n.split(/\s*\/\s*/)[0].replace(/\s*[（(]旧[^）)]*[）)]\s*/g, "").trim();
  }
  function parse(html) {
    const total = Number((stripTags(html).match(/検索結果：\s*(\d+)件/) || [])[1] || 0);
    const out = [];
    for (const b of html.split('<div class="search_company_name').slice(1)) {
      const m = b.match(/href="\/member\/companies\/outline\/([0-9]+-[0-9]+)\/"\s*>([\s\S]*?)<\/a>/); if (!m) continue;
      const text = stripTags(b.slice(0, 8000)); const at = text.indexOf("英語");
      out.push({ name: fixName(m[2]), url: `https://global.mynavi.jp/member/companies/outline/${m[1]}/`, key: m[1], pref: at >= 0 ? prefOf(text.slice(at, at + 200)) : "" });
    }
    return { total, out };
  }
  return {
    id: "global-mynavi", kind: "list", how: "業種ごとに分けた企業検索の1ページ目（? なしの URL）を読む（Crawl-delay 120 秒）", expect: 31, delayMs: 120000, everyDays: 7,
    async *list(ctx) {
      for (const g of GROUPS) {
        const html = await ctx.getText(B + g); if (!html) continue;
        const { total, out } = parse(html);
        if (total > PER_PAGE && g.includes(".")) {
          // 1ページに収まらないので業種1つずつに分けて開き直す（同じ会社が複数の業種に出ても key で1社にまとまる）。読めた20社は先に返す
          yield* out;
          for (const one of g.split(".")) {
            const h = await ctx.getText(B + one); if (!h) continue;
            const r = parse(h);
            if (r.total > PER_PAGE) ctx.log(`マイナビ国際派：業種${one} は ${r.total}社あり、?page= が robots で禁止のため ${PER_PAGE}社までしか読めません`);
            yield* r.out;
          }
          continue;
        }
        if (total > PER_PAGE) ctx.log(`マイナビ国際派：業種${g} は ${total}社あり、${PER_PAGE}社までしか読めません`);
        yield* out;
      }
    },
  };
})();

// ==== br-campus ====
ADAPTERS["br-campus"] = (() => {
  // ビズリーチ・キャンパス：企業ページ（/companies/）は robots.txt で禁止。「導入企業一覧」（/staticpages/companies）は社名のロゴを並べた画像1枚だけで、
  //   しかも「一部」と書いてある。イベント一覧は画面が JS で作っていて、ログインなしで呼べる公開 API（/api/events/special/no-session）は運営事務局の特集イベントしか返さない（2026-11-30 確認）。
  return {
    id: "br-campus", kind: "none",
    reason: "企業ページは robots.txt で禁止、導入企業一覧は画像だけ、イベント一覧はログインしないと企業が出ない",
    expect: 0, delayMs: 2000, everyDays: 30,
    async *list() {},
  };
})();

// ==== offerbox ====
ADAPTERS["offerbox"] = (() => {
  // OfferBox：逆求人型なので学生向けの公開の企業一覧は無い（企業ページはログイン後）。
  //   企業向けサイトの「導入事例」（/company/cases）に、使っている会社の名前（company_name）が並ぶ。全件が1ページに出ている
  //   （page/2 以降も同じ中身を返すので1ページだけ読む）。2026-11 実測 約95社。導入事例＝この媒体で新卒採用をしている証拠として「利用企業」で返す
  //   robots.txt の Crawl-delay は 5 秒（fetch.js が従う）
  const URL0 = "https://offerbox.jp/company/cases";
  return {
    id: "offerbox", kind: "list", how: "企業向けサイトの導入事例一覧（1ページに全件）の社名を読む", expect: 90, delayMs: 5000, everyDays: 7,
    async *list(ctx) {
      const html = await ctx.getText(URL0); if (!html) return;
      // 事例1件＝ <div class="company_name">社名</div> の直後に事例ページへのリンク
      const re = /class="company_name">([^<]*)<\/div>\s*<a href="(https:\/\/offerbox\.jp\/company\/cases\/(\d+)\.html)"/g;
      let m; while ((m = re.exec(html))) {
        const name = m[1].replace(/\s*様$/, "").trim(); if (!name) continue;   // 上の「ピックアップ」枠は社名が空なので飛ばす（下の一覧に同じ会社が出る）
        yield { name, url: m[2], key: name, grad: "利用企業" };   // 1社に事例が2本あることがあるので社名で見分ける
      }
    },
  };
})();

// ==== campus-doda ====
ADAPTERS["campus-doda"] = (() => {
  // dodaキャンパス：学生向けの画面は JS だけで出る（どの URL も index.html に飛ばす作り）うえ、企業ページはログイン後。
  //   企業向けサイトの「活用事例」は一覧が JS で読み込まれ、サイトマップに載る事例ページも 6社分だけ（2026-11 実測）。
  //   数社の事例では利用企業の全体を表さないので読まない
  return {
    id: "campus-doda", kind: "none", reason: "学生向けは JS だけの画面でログインが必要。企業向けの活用事例も6社分しか外から見えず、利用企業の全体を表さない", expect: 0,
  };
})();

// ==== kimisuka ====
ADAPTERS["kimisuka"] = (() => {
  // キミスカ：逆求人型で、企業ページはログイン後（サイトマップは記事だけ）。
  //   企業向けサイトの活用事例（/company/case）もピックアップ数件だけで、利用企業の一覧は無い（2026-11 実測）
  return {
    id: "kimisuka", kind: "none", reason: "企業ページはログインしないと見られない。企業向けサイトの活用事例も数件だけで、利用企業の一覧が無い", expect: 0,
  };
})();

// ==== iroots ====
ADAPTERS["iroots"] = (() => {
  // iroots（エン・ジャパン）：学生向けは Vue の画面で中身が JS でしか出ず、企業ページはログイン後。
  //   /company/ は企業の管理ログインに飛ぶだけで、導入企業の一覧も見当たらない（2026-11 実測）
  return {
    id: "iroots", kind: "none", reason: "企業ページはログインが必要で、画面は JS でしか出ない。企業向けの導入企業一覧も無い", expect: 0,
  };
})();

// ==== lognavi ====
ADAPTERS["lognavi"] = (() => {
  // Lognavi：適性検査アプリからのスカウト型で、学生向けの公開の企業一覧は無い（企業向けトップのロゴ約150個は社名の無い画像）。
  //   企業向けの「導入事例一覧」（/review-all/）に、事例ごとの社名が載る（2026-11 実測 15社）。数は少ないが社名がはっきり並ぶので「利用企業」で返す

  const CORP = /(?:株式会社|有限会社|合同会社|学校法人|医療法人|社会福祉法人)[^\s（(]{1,30}|[^\s）)]{1,30}(?:株式会社|有限会社|合同会社)/;
  return {
    id: "lognavi", kind: "list", how: "企業向けサイトの導入事例一覧（1ページ）の社名を読む", expect: 15, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const html = await ctx.getText("https://lognavi.com/review-all/"); if (!html) return;
      // 事例1件＝ <a ... href="https://lognavi.com/reviewN/"> の中に「見出し・社名・業種・採用数」が並ぶ。見出しの文にも社名が入ることがあるので、
      // 見出しを除いたあとの、会社の形（株式会社〇〇・〇〇株式会社・学校法人〇〇）に当たる最初の語を社名とする
      const re = /<a [^>]*href="(https:\/\/lognavi\.com\/review(\d+)\/)"[^>]*>([\s\S]*?)<\/a>/g;
      let m; while ((m = re.exec(html))) {
        const parts = stripTags(m[3].replace(/<\/(p|h\d|div|span)>/g, "\n")).split(/\s{2,}|\n/).map((s) => s.trim()).filter(Boolean);
        const t = stripTags(m[3]);
        const hit = (parts.find((p) => new RegExp("^(" + CORP.source + ")").test(p) && p.length <= 45) || "").match(CORP) || t.match(CORP);
        if (!hit) continue;
        const name = hit[0].replace(/[（(].*$/, "").trim();   // 「株式会社キャムコム（ビジネス総合職採用）」の採用区分は外す
        yield { name, url: m[1], key: name, grad: "利用企業" };
      }
    },
  };
})();

// ==== hr-ababa ====
ADAPTERS["hr-ababa"] = (() => {
  // ABABA：最終面接まで進んだ学生をスカウトする逆求人型で、学生向けの公開の企業一覧は無い。
  //   企業向けの載っているのはロゴ十数社（全体は「累計3,500社以上」）と、biz.ababa.co.jp の導入事例 約20本だけ。
  //   事例の社名は記事の見出しの文の中にしか無く（「東横化学が『ABABA』で…」）、きちんと取り出せないので読まない（2026-11 実測）
  return {
    id: "hr-ababa", kind: "none", reason: "公開の企業一覧が無い。企業向けはロゴ十数社と導入事例 約20本だけで、事例の社名も見出しの文中にしか無い", expect: 0,
  };
})();

// ==== careerticket ====
ADAPTERS["careerticket"] = (() => {
  // キャリアチケット就職（スカウト・エージェント）：学生向けの「企業を探す」（/company/）に掲載企業がある。
  //   一覧の2ページ目以降は ?page= で、robots.txt が「*?*page=*」を禁止しているので一覧はたどらない。
  //   代わりに robots.txt に載る company-sitemap.xml に企業ページ（/company/B + 9桁/）が全社分あり（2026-11 実測 635社）、
  //   社名（見出し h1）と本社の住所（会社概要の住所）を各社のページから読む（電話・公式サイトは載っていない）

  return {
    id: "careerticket", kind: "list", how: "企業サイトマップの企業ページを全部読む（一覧のページ送りは robots で禁止）", expect: 600, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const ids = new Set();
      for await (const loc of ctx.sitemap("https://careerticket.jp/company-sitemap.xml")) { const m = loc.match(/\/company\/(B\d{9})\/$/); if (m) ids.add(m[1]); }
      ctx.log(`キャリアチケット：サイトマップに ${ids.size}社`);
      for (const id of ids) {
        const url = `https://careerticket.jp/company/${id}/`;
        const html = await ctx.getText(url); if (!html) continue;
        const name = stripTags((html.match(/class="p-companyDetail__companyName"[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || "");
        if (!name) continue;
        // 住所は「会社概要」の社名のすぐあと。見つからなければページ上部（業種タグの下）の住所から取る
        const text = stripTags(html); const i = text.indexOf("会社概要");
        const pref = (i >= 0 ? prefOf(text.slice(i, i + 120)) : "") || prefOf(text.slice(text.indexOf(name), text.indexOf(name) + 1500));
        yield { name, url, key: id, pref };
      }
    },
  };
})();

// ==== jobrass ====
ADAPTERS["jobrass"] = (() => {
  // JOBRASS新卒（アイデム）：jobrass.com はさくらの共用サーバーの初期状態（http は 403、https は別名の証明書）で、
  //   www.jobrass.com は名前が引けない（2026-11 実測）。アイデムのサイトから行けるのは新卒紹介（エージェント、agent.jobrass.com）だけで、
  //   企業一覧は公開していない。逆求人の JOBRASS新卒 は終了したとみられる
  return {
    id: "jobrass", kind: "none", reason: "公式の jobrass.com に中身が無く（サービス終了とみられる）、アイデムの新卒紹介（agent.jobrass.com）も企業一覧を公開していない", expect: 0,
  };
})();

// ==== cheercareer ====
ADAPTERS["cheercareer"] = (() => {
  // チアキャリア：学生向けの企業検索（/companies）に掲載企業が 20社ずつ並ぶ（2026-11 実測 1,213件・61ページ）。
  //   一覧のカードに社名（span.name）が出るので、企業ページは開かない。カードの「勤務地」は複数の勤務先で本社ではないので pref には入れない。
  //   最後のページを過ぎると 1ページ目に戻される（空にならない）ので、件数の表示からページ数を決め、新しい会社が出なくなっても止める

  return {
    id: "cheercareer", kind: "list", how: "企業検索の一覧（/companies?page=N）を件数の表示から決めたページ数まで読む", expect: 1200, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seen = new Set(); let last = 200;
      for (let page = 1; page <= last; page++) {
        const r = await ctx.get(`https://cheercareer.jp/companies${page > 1 ? "?page=" + page : ""}`);
        if (r.status !== 200) return;
        if (page > 1 && !/[?&]page=\d+/.test(r.url)) return;   // 1ページ目に戻された＝最後を過ぎた
        const html = r.text;
        if (page === 1) {
          const total = +((html.match(/class='red'>(\d+)<\/span>\s*件が該当/) || [])[1] || 0);
          if (total) last = Math.ceil(total / 20);
          ctx.log(`チアキャリア：${total || "?"}件・${last}ページ`);
        }
        let fresh = 0;
        // カード1枚＝ <div class='list-company ...'> の中に /companies/{id} と <span class='name'>社名</span>
        for (const card of html.split("<div class='list-company").slice(1)) {
          const id = (card.match(/href="\/companies\/(\d+)"/) || [])[1];
          const name = stripTags((card.match(/<span class='name'>([\s\S]*?)<\/span>/) || [])[1] || "");
          if (!id || !name || seen.has(id)) continue;
          seen.add(id); fresh++;
          if (id === "2") continue;   // 株式会社Cheer＝チアキャリアの運営会社自身なので外す
          yield { name, url: `https://cheercareer.jp/companies/${id}`, key: id };
        }
        if (!fresh) return;
      }
    },
  };
})();

// ==== matcher ====
ADAPTERS["matcher"] = (() => {
  // Matcher（マッチャー）：学生向けは OB・OG 訪問のサービスで、載っている会社名は「OB・OG の勤め先」であって採用している会社ではない。
  //   新卒採用のスカウト（Matcher Scout）の企業向けサイト enterprise.matcher.jp の「導入事例」（/case/page/N）に、
  //   事例ごとの社名（div.company-name）が並ぶ（2026-11 実測 3ページ・42本。うち新しい10本はカードの社名が空なので事例ページを開く）。導入事例＝この媒体で新卒採用をしている証拠として「利用企業」で返す

  const B = "https://enterprise.matcher.jp/case";
  return {
    id: "matcher", kind: "list", how: "Matcher Scout の導入事例一覧（/case/page/N）の社名を読む", expect: 40, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      for (let page = 1; page <= 30; page++) {
        const html = await ctx.getText(page === 1 ? B : `${B}/page/${page}`); if (!html) return;
        let n = 0;
        // 事例カード1枚＝ <a href=".../case/{slug}"> の中に <div class="company-name">社名</div>
        const re = /<a href="(https:\/\/enterprise\.matcher\.jp\/case\/([a-z0-9-]+))">[\s\S]*?<div class="company-name">([\s\S]*?)<\/div>/g;
        let m; while ((m = re.exec(html))) {
          let name = stripTags(m[3]).replace(/\s*様$/, "");
          // 新しい事例はカードの社名が空。そのときだけ事例ページを1枚開き、説明文「〇〇様に「Matcher Scout」を導入いただいた…」から取る
          if (!name) {
            const one = await ctx.getText(m[1]);
            name = stripTags((one.match(/<meta name="description" content="([^"]{2,60}?)様に/) || [])[1] || "");
          }
          n++; if (name) yield { name, url: m[1], key: name, grad: "利用企業" };
        }
        if (!n || !html.includes(`/case/page/${page + 1}"`)) return;   // 次のページへのリンクが無ければ最後
      }
    },
  };
})();

// ==== baseme ====
ADAPTERS["baseme"] = (() => {
  // BaseMe（旧エシカル就活）：学生向けの企業一覧（/companies）は画面が JS で出すが、その画面が呼ぶ公開の JSON（/api/v1/companies）を
  //   ログインなしで読める（robots.txt は全部許可）。2026-11 実測 217社、1回 50社ずつ 5回で読み切れる。
  //   一覧の会社名には「【白石麻衣さんCM出演中★】」「- Hilti Corporation」「【みずほ銀行】GCFコース」のような飾りが付くので外す
  //   （サイトマップは cdn.baseme.app にあり、そちらの robots.txt が 502 で確かめられないので使わない）
  const API = "https://baseme.app/api/v1/companies";
  const PER = 50;

  // 「【〇〇】」の飾りを外す。社名が【】の中にしか無い（「【みずほ銀行】GCFコース」）ときは中身を社名にする
  function cleanName(raw) {
    let s = String(raw || "").trim();
    const only = s.match(/^【([^】]+)】[^【]*$/);
    if (only && !/(株式会社|有限会社|合同会社|法人)/.test(s.replace(only[0], "")) && !/(株式会社|有限会社|合同会社)/.test(s.replace(/【[^】]*】/, ""))) return only[1].trim();
    s = s.replace(/【[^】]*】/g, " ").replace(/\s+-\s+[A-Za-z][\w .,&-]*$/, "").replace(/（[^）]*）$/, "").replace(/\s+/g, " ").trim();
    return s;
  }

  return {
    id: "baseme", kind: "list", how: "企業一覧の画面が呼ぶ公開 JSON（/api/v1/companies）を50社ずつ読む", expect: 210, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let total = Infinity;
      for (let page = 1; (page - 1) * PER < total && page <= 100; page++) {
        const q = new URLSearchParams({ "pagination[page_number]": page, "pagination[display_limit]": PER, "sort_by[value]": "recommended", "search[is_show_list]": "true" });
        const j = await ctx.getJson(`${API}?${q}`); if (!j || !Array.isArray(j.companies)) return;
        if (page === 1) { total = +j.total_count || 0; ctx.log(`BaseMe：${total}社`); }
        if (!j.companies.length) return;
        for (const c of j.companies) {
          const name = cleanName(c.name); if (!name || /^BaseMe/i.test(name)) continue;   // 「BaseMe コミュニティーマネージャー」など運営会社自身の募集は外す
          yield { name, url: `https://baseme.app/companies/${c.id}`, key: String(c.id) };
        }
      }
    },
  };
})();

// ==== job-tv ====
ADAPTERS["job-tv"] = (() => {
  // JOBTV新卒：媒体一覧の job-tv.jp は名前が引けず、実際のサイトは jobtv.jp（2026-11 実測）。
  //   画面は JS で出るが、robots.txt に載るサイトマップに企業ページ（/company/detail/CP11-…）が全社分あり（2026-11 実測 467社）、
  //   各ページの <title>「〇〇の会社の紹介動画・採用情報 - JOBTV新卒」に社名が入っているので、それを読む（所在地などは JS でしか出ない）

  const CORP = /(株式会社|有限会社|合同会社|合資会社|法人|組合|機構)/;
  // 「笑顔道鍼灸整骨院グループ（株式会社爽健グローバル）」のようにブランド名（正式な社名）の形なら、かっこの中の正式な社名を使う
  function nameOf(title) {
    let s = stripTags(title).replace(/の会社の紹介動画[\s\S]*$/, "").replace(/\s*[-|｜]\s*JOBTV[\s\S]*$/, "").trim();
    const m = s.match(/^(.+?)[（(]([^（()）]+)[）)]$/);
    if (m) s = CORP.test(m[2]) && !CORP.test(m[1]) ? m[2].trim() : m[1].trim();
    return s;
  }

  return {
    id: "job-tv", kind: "list", how: "jobtv.jp のサイトマップの企業ページを全部読み、title の社名を取る", expect: 450, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const ids = new Set();
      for await (const loc of ctx.sitemap("https://jobtv.jp/sitemap.xml")) { const m = loc.match(/\/company\/detail\/(CP[\d-]+)/); if (m) ids.add(m[1]); }
      ctx.log(`JOBTV：サイトマップに ${ids.size}社`);
      for (const id of ids) {
        const url = `https://jobtv.jp/company/detail/${id}`;
        const html = await ctx.getText(url); if (!html) continue;
        const name = nameOf((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "");
        if (!name || /^動画から始まる/.test(name)) continue;   // 掲載が終わった会社はトップと同じ title になる
        yield { name, url, key: id };
      }
    },
  };
})();

// ==== meetscompany ====
ADAPTERS["meetscompany"] = (() => {
  // ミーツカンパニー（DYM）：合同説明会型のイベントで、イベントのページは参加企業の名前を伏せている（「参加企業が隠されていた」と書かれている）。
  //   サイトマップもトップ・イベント案内など5ページだけで、企業一覧は無い（2026-11 実測）
  return {
    id: "meetscompany", kind: "none", reason: "イベントの参加企業名を伏せていて、企業一覧のページも無い", expect: 0,
  };
})();

// ==== in-fra ====
ADAPTERS["in-fra"] = (() => {
  // Infraインターン：長期インターン（学生の有給インターン）の求人サイト。新卒の本選考とは限らないので grad は「長期インターン」。
  //   ブラウザを名乗ると 403 で断られるので、MOCHICA-media-check だけを名乗る（ua: "honest"。robots.txt もこれで読める）。
  //   「企業一覧」（/long-internships/companies）は1ページに約2,100社あるが、募集を終えた会社も入っているので使わない。
  //   いま募集中のインターンの一覧（/long-internships?page=N）に1件ごとの社名（span.company-name）があり、
  //   2026-11 実測で 1,026件・50件ずつ21ページ。1社が複数の募集を出し、各ページの上に同じ「Pickup」も出るので社名で見分ける。
  //   カードの地名は勤務地で本社ではないので pref には入れない

  const B = "https://www.in-fra.jp/long-internships";
  return {
    id: "in-fra", kind: "list", ua: "honest", how: "募集中のインターン一覧（/long-internships?page=N）の社名を件数から決めたページ数まで読む", expect: 700, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 100;
      for (let page = 1; page <= last; page++) {
        const html = await ctx.getText(page === 1 ? B : `${B}?page=${page}`); if (!html) return;
        if (page === 1) {
          const total = +(((html.match(/class="hit-count">([\d,]+)件該当/) || [])[1] || "0").replace(/,/g, ""));
          if (total) last = Math.ceil(total / 50);
          ctx.log(`Infraインターン：募集 ${total || "?"}件・${last}ページ`);
        }
        let n = 0;
        // 募集1件＝ <a href=".../long-internships/preview/{id}..." data-id="{id}"> の中に <span class="company-name">社名</span>
        for (const card of html.split(/(?=<a href="https:\/\/www\.in-fra\.jp\/long-internships\/preview\/\d+)/).slice(1)) {
          const id = (card.match(/data-id="(\d+)"/) || [])[1];
          const name = stripTags((card.match(/<span class="company-name">([\s\S]*?)<\/span>/) || [])[1] || "");
          if (!id || !name) continue;
          n++; yield { name, url: `${B}/${id}`, key: name, grad: "長期インターン" };
        }
        if (!n) return;
      }
    },
  };
})();

// ==== 01intern ====
ADAPTERS["01intern"] = (() => {
  // ゼロワンインターン：長期インターン（学生の有給インターン）の求人サイト。新卒採用の本選考とは限らないので grad は「長期インターン」。
  //   「募集企業一覧」（/corporation/list.html?page=N）に 20社ずつ社名（h4）が並ぶ（2026-11 実測 2,842件・143ページ）。
  //   求人一覧のほうは社名の代わりにブランド名（「目白ホワイトクリニック」など）が出るので、企業一覧を使う。所在地は一覧に無い。
  //   最後のページを過ぎたときの動きが分からないので、件数の表示からページ数を決め、新しい会社が出なくなっても止める

  const B = "https://01intern.com/corporation/list.html";
  return {
    id: "01intern", kind: "list", how: "募集企業一覧（/corporation/list.html?page=N）を件数の表示から決めたページ数まで読む", expect: 2800, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seen = new Set(); let last = 400;
      for (let page = 1; page <= last; page++) {
        const html = await ctx.getText(page === 1 ? B : `${B}?page=${page}`); if (!html) return;
        if (page === 1) {
          const total = +(((html.match(/全([\d,]+)件中/) || [])[1] || "0").replace(/,/g, ""));
          if (total) last = Math.ceil(total / 20);
          ctx.log(`ゼロワンインターン：${total || "?"}社・${last}ページ`);
        }
        let fresh = 0;
        // 1社＝ <a href="/corporation/{id}"><h4>社名</h4></a>
        const re = /<a target="_self" href="\/corporation\/(\d+)">\s*<h4>([\s\S]*?)<\/h4>/g;
        let m; while ((m = re.exec(html))) {
          const id = m[1]; const name = stripTags(m[2]); if (!name || seen.has(id)) continue;
          seen.add(id); fresh++;
          yield { name, url: `https://01intern.com/corporation/${id}`, key: id, grad: "長期インターン" };
        }
        if (!fresh) return;
      }
    },
  };
})();

// ==== careerbaito ====
ADAPTERS["careerbaito"] = (() => {
  // キャリアバイト：careerbaito.com・www.careerbaito.com とも名前が引けない（2026-11 実測）。サイトが閉じたとみられる
  return {
    id: "careerbaito", kind: "none", reason: "careerbaito.com が名前を引けず、サイトが閉鎖されたとみられる", expect: 0,
  };
})();

// ==== jeek ====
ADAPTERS["jeek"] = (() => {
  // JEEK：jeek.jp は運営会社（Techouse）のサイト jp.techouse.com に転送されるだけで、求人サイトとしては閉じている（2026-11 実測）
  return {
    id: "jeek", kind: "none", reason: "jeek.jp は運営会社のサイトに転送されるだけで、サービスが終了している", expect: 0,
  };
})();

// ==== internshipguide ====
ADAPTERS["internshipguide"] = (() => {
  // インターンシップガイド：「企業の新卒募集要項・就活情報一覧」（/companies/companyList/page:N）に 18社ずつ社名が並ぶ
  //   （2026-11 実測 56ページ・約1,000社。サイトマップの企業ページ 1,014件と合う）。一覧だけで社名が取れるので企業ページは開かない。
  //   最後のページを過ぎると 1ページ目に戻される（空にならない）ので、たどり着いた URL と新しい会社が出たかで止める。
  //   インターンと本選考の両方の情報を載せるサイトで、会社ごとの区別は一覧に無いので grad は空

  const B = "https://internshipguide.jp/companies/companyList";
  const CORP = /(株式会社|有限会社|合同会社|法人)/;
  return {
    id: "internshipguide", kind: "list", how: "企業一覧（/companies/companyList/page:N）を最後のページまで読む", expect: 1000, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seen = new Set();
      for (let page = 1; page <= 300; page++) {
        const r = await ctx.get(page === 1 ? B : `${B}/page:${page}`); if (r.status !== 200) return;
        if (page > 1 && !/\/page:\d+/.test(r.url)) return;   // 1ページ目に戻された＝最後を過ぎた
        let fresh = 0;
        // 1社＝ <a href="/companies/company/{id}"><h4 class="company-unit__title">社名</h4></a>
        const re = /<a href="\/companies\/company\/(\d+)"[^>]*><h4 class="company-unit__title">([\s\S]*?)<\/h4>/g;
        let m; while ((m = re.exec(r.text))) {
          const id = m[1]; if (seen.has(id)) continue;
          let name = stripTags(m[2]);
          // 「日本製鉄株式会社（新日鐵住金）」の旧社名・通称のかっこは外す（かっこの前が会社の形のときだけ）
          const p = name.match(/^(.+?)\s*[（(][^（()）]*[）)]$/); if (p && CORP.test(p[1])) name = p[1];
          if (!name) continue;
          seen.add(id); fresh++;
          yield { name, url: `https://internshipguide.jp/companies/company/${id}`, key: id };
        }
        if (!fresh) return;
      }
    },
  };
})();

// ==== yourturn ====
ADAPTERS["yourturn"] = (() => {
  // ユアターン：yourturn.jp・www.yourturn.jp とも名前が引けず、似た名前（yourturn.net）は売り物のドメインの待受ページだった（2026-11 実測）。
  //   公式サイトが確かめられない
  return {
    id: "yourturn", kind: "none", reason: "yourturn.jp が名前を引けず、公式サイトが確かめられない（閉鎖の可能性）", expect: 0,
  };
})();

// ==== renew ====
ADAPTERS["renew"] = (() => {
  // Renew：媒体一覧に URL が無い。名前から推した renew.jp は別の会社の初期ページ、re-new.jp は無関係の会社（東北工材）、
  //   renew-intern.jp などは名前が引けなかった（2026-11 実測）。公式サイトが確かめられない
  return {
    id: "renew", kind: "none", reason: "URL が分からず、名前から推したドメインはどれも別のサイトか存在しない", expect: 0,
  };
})();

// ==== job-draft ====
ADAPTERS["job-draft"] = (() => {
  // ジョブドラフトNavi：高校生向けの求人サイト。画面は Flutter（JS）で出るが、その画面が呼ぶ公開の JSON
  //   /api/navi/jobs?page=N（robots.txt で禁止なし。Accept: application/json が要る）に 90件ずつ求人と社名が並ぶ（2026-11 実測 3,349件・38ページ）。
  //   robots.txt が /company/ を禁止しているので企業ページは使わない。一覧の city_ids は勤務地で本社ではないので pref には入れない。
  //   1社が複数の求人を出すので、社名で見分ける（2026-11 の試しでは求人270件で181社＝全体で約2,200社の見込み）
  const API = "https://job-draft.com/api/navi/jobs";
  return {
    id: "job-draft", kind: "list", how: "求人一覧の画面が呼ぶ公開 JSON（/api/navi/jobs?page=N）を件数から決めたページ数まで読む", expect: 2200, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      let last = 200;
      for (let page = 1; page <= last; page++) {
        const j = await ctx.getJson(`${API}?page=${page}`); if (!j || !Array.isArray(j.jobs) || !j.jobs.length) return;
        if (page === 1) { if (+j.count) last = Math.ceil(j.count / j.jobs.length); ctx.log(`ジョブドラフト：求人 ${j.count}件・${last}ページ`); }
        for (const x of j.jobs) {
          if (x.closed) continue;   // 締め切った求人は「いま掲載」に入れない
          const name = String(x.company_name || "").trim(); if (!name || /ジンジブ/.test(name)) continue;   // 株式会社ジンジブ＝ジョブドラフトの運営会社自身の募集は外す
          yield { name, url: `https://job-draft.com/jobs/${x.id}`, key: name, grad: "高卒" };
        }
      }
    },
  };
})();

// ==== harikennabi ====
ADAPTERS["harikennabi"] = (() => {
  // ハリケンナビ：高校生向けの求人サイト（関西中心）。robots.txt は無い（404）。
  //   「高卒向け求人一覧」（/recruit/?p=N）に求人が並び、1件ごとに社名（p.fc-navy）が出る（2026-11 実測 14ページ）。
  //   一覧だけで社名が取れるので求人ページは開かない。一覧の「勤務地」は本社ではないので pref には入れない。
  //   上部の「おすすめ限定企業」の横流しは一覧の求人と重なるので読まない（求人の番号で重なりを消す）

  // 社名に付く飾り（【東証プライム上場】《大阪》≪東京≫（デンソーグループ）や「〇〇工場」「特別養護老人ホーム〇〇」の事業所名）を外す
  function cleanName(raw) {
    let s = stripTags(raw).replace(/【[^】]*】|《[^》]*》|≪[^≫]*≫|＜[^＞]*＞/g, " ");
    s = s.replace(/(株式会社|有限会社|合同会社)\s+/g, "$1").replace(/\s+(株式会社|有限会社|合同会社)/g, "$1");
    for (let i = 0; i < 2; i++) s = s.trim().replace(/\s*[（(][^（()）]*[）)]$/, "");
    // 「JFE条鋼株式会社豊平製造所」「日本金属株式会社板橋工場」→ 会社の形までで切る
    s = s.replace(/^(.*?(?:株式会社|有限会社|合同会社))\S*?(工場|製造所|支店|支社|営業所|事業所|センター)$/, "$1");
    // 「社会福祉法人大山 特別養護老人ホームときわの杜」→ 法人名だけ
    s = s.replace(/(法人)\s+/, "$1").replace(/^((?:社会福祉|医療|学校)法人\S+)\s.+$/, "$1");
    // 「株式会社トークス ドコモショップ ボーノ相模大野店」「株式会社三井三池製作所 神奈川事業所」→ 空白のあとが店・事業所なら切る
    s = s.replace(/^(\S*(?:株式会社|有限会社|合同会社)\S*)\s.*(店|事業所|工場|支店|営業所|ホーム|園)$/, "$1");
    return s.replace(/\s+/g, " ").trim();
  }

  return {
    id: "harikennabi", kind: "list", how: "高卒向け求人一覧（/recruit/?p=N）を新しい求人が出なくなるまで読む", expect: 120, delayMs: 2000, everyDays: 7,
    async *list(ctx) {
      const seen = new Set();
      for (let page = 1; page <= 100; page++) {
        const html = await ctx.getText(`https://www.harikennabi.jp/recruit/${page > 1 ? "?p=" + page : ""}`); if (!html) return;
        let fresh = 0;
        // 求人1件＝ <a href="/recruit/{番号}"><p class="fc-navy ...">社名<span class="closed_index">[2次募集積極企業！]</span></p>
        const re = /<a href="\/recruit\/(\d+)">\s*<p class="fc-navy[^"]*">([\s\S]*?)<\/p>/g;
        let m; while ((m = re.exec(html))) {
          const id = m[1]; if (seen.has(id)) continue;
          const name = cleanName(m[2].replace(/<span[\s\S]*?<\/span>/g, ""));
          if (!name) continue;
          seen.add(id); fresh++;
          yield { name, url: `https://www.harikennabi.jp/recruit/${id}`, key: name, grad: "高卒" };   // 1社が複数の求人を出すので社名で見分ける
        }
        if (!fresh || !html.includes(`p=${page + 1}"`)) return;   // 次のページへのリンクが無ければ最後
      }
    },
  };
})();
