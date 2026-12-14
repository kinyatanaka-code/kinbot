// 口コミの抜き出し（2026-12-14 福井さん「口コミの収集ロジックを構築・Claude in Chrome で収集」）。手順の全体は dev/mcreview-collect.md。
//   使い方：口コミサイトのページを開き、そのサイトのかたまり（==== サイト名 ==== から次の ==== の前まで）だけを
//   Claude in Chrome の javascript_tool にそのまま貼って動かす（ページを開くたびに貼る。4サイト全部を貼らなくてよい）。
//   返すもの：{ site, kind, company, candidates, items, next, blocked }
//     - kind=search：candidates（同じ名前の別の会社も並ぶ。所在地・業界で本人か確かめてから選ぶ）
//     - kind=reviews：items（text は要点を書くための材料で、DB には入れない。要点は自分の言葉で120字までに書く）
//   URL は返さない（引数つきの URL や「2025.01.28」のような点で区切った文字は、道具が伏せてしまう）。
//   代わりに番号 ref を返し、リンクは kinbot（server/mcreview.js の REVIEW_SOURCES）が組み立てる。
//   ページのつくりは 2026-12-14 に確かめたもの。サイトが変わって items が0件になったら、ここを直す。

// ==== openwork ====（検索 company_list・口コミ一覧 company_answer.php）
(() => {
  const T = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : "");
  const num = (s) => { const m = String(s || "").normalize("NFKC").replace(/,/g, "").match(/\d+(\.\d+)?/); return m ? +m[0] : null; };
  const clean = (s) => String(s || "").replace(/続きを(読む|見る)[（(][^）)]*[）)]/g, "").replace(/(会員登録|無料のユーザー登録)[\s\S]*$/, "").replace(/\s+/g, " ").trim().slice(0, 300);
  const out = { site: "openwork", kind: "", company: {}, candidates: [], items: [], next: false, blocked: /ログインして|アクセスが制限/.test(document.title) };
  if (/company_list/.test(location.pathname)) {
    out.kind = "search";
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="company.php?m_id="]')) {
      const mid = new URL(a.href).searchParams.get("m_id"); if (!mid || seen.has(mid)) continue; seen.add(mid);
      let box = a; while (box.parentElement && !/社員クチコミ/.test(box.innerText)) box = box.parentElement;
      const t = box.innerText.replace(/\s+/g, " ");
      out.candidates.push({ name: T(a), ref: { mid }, score: num((t.match(/\s(\d\.\d\d?)\s/) || [])[1]), count: num((t.match(/社員クチコミ\s*([\d,]+)\s*件/) || [])[1]), industry: (t.match(/\s(\S+業界)\s/) || [])[1] || "" });
    }
  } else if (/company_answer/.test(location.pathname)) {
    out.kind = "reviews";
    out.company = { ref: { mid: new URLSearchParams(location.search).get("m_id") }, name: document.title.replace(/の「[\s\S]*$/, "") };
    for (const art of document.querySelectorAll("article.article")) {
      const one = art.querySelector('a[href*="one_answer.php"]'); if (!one) continue;
      const u = new URL(one.href); const vid = u.searchParams.get("vid"), qco = u.searchParams.get("qco"); if (!vid) continue;
      // 回答者：「（雇用形態）、（部署）、職種、（役職）、在籍3年未満、現職、新卒入社、男性、会社名」。かっこの項目は抜けることがある
      //   （例「営業、メンバー、在籍…」「メディア事業部、営業、リーダー、在籍…」「アルバイト、営業、一般、在籍…」）。
      //   在籍より前から役職・雇用形態を外し、職種らしい言葉があればそれ、無ければ部署でないもの、それも無ければ残ったもの
      const who = T(art.querySelector("dt a")).split(/[、,]/).map((x) => x.trim());
      const at = who.findIndex((x) => /^在籍/.test(x));
      const pre = (at >= 0 ? who.slice(0, at) : who.slice(0, 1)).filter((x) => !/^(メンバー|一般|リーダー|主任|係長|課長|次長|部長|マネージャー|管理職|担当|スタッフ|役員|正社員|契約社員|アルバイト|パート|派遣社員|業務委託)$/.test(x));
      const role = pre.find((x) => /営業|事務|企画|エンジニア|技術|開発|販売|製造|看護|介護|保育|経理|人事|総務|マーケ|コンサル|デザイン|研究|設計|施工|店長|接客|ドライバ/.test(x))
        || pre.filter((x) => !/(部|課|室|本部|センター)$/.test(x)).pop() || pre.pop() || "";
      const rt = [...art.querySelectorAll("dt span")].map(T).find((x) => /^\d(\.\d)?$/.test(x));
      out.items.push({ ref: { vid, qco }, extId: `${vid}_${qco}`, role, rating: rt ? +rt : null, topic: T(art.querySelector("h3 a.fs-16")), posted: T(art.querySelector("time")),
        who: who.filter((x) => /入社|現職|退社|在籍/.test(x)).join("・"), text: clean(T(art.querySelector("dd.article_answer"))) });
    }
    out.next = !!document.querySelector('a[href*="next_page="]');
  }
  out.n = out.items.length;
  return out;
})();

// ==== jobtalk ====（転職会議。検索 /companies/search・会社 /companies/番号・口コミ一覧 /companies/番号/answers）
(() => {
  const T = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : "");
  const num = (s) => { const m = String(s || "").normalize("NFKC").replace(/,/g, "").match(/\d+(\.\d+)?/); return m ? +m[0] : null; };
  const clean = (s) => String(s || "").replace(/続きを(読む|見る)[（(][^）)]*[）)]/g, "").replace(/(会員登録|無料のユーザー登録)[\s\S]*$/, "").replace(/\s+/g, " ").trim().slice(0, 300);
  const pathOf = (h) => { try { return new URL(h, location.href).pathname; } catch { return ""; } };
  const path = location.pathname, body = document.body.innerText;
  const out = { site: "jobtalk", kind: "", company: {}, candidates: [], items: [], next: false, blocked: false };
  if (/^\/companies\/search/.test(path)) {
    out.kind = "search";
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="/companies/"]')) {
      const m = pathOf(a.href).match(/^\/companies\/(\d+)$/); if (!m || seen.has(m[1]) || !T(a) || /件$|最新の口コミ/.test(T(a))) continue; seen.add(m[1]);
      let box = a; while (box.parentElement && !/\d件/.test(box.innerText)) box = box.parentElement;
      const t = box.innerText.replace(/\s+/g, " ");
      out.candidates.push({ name: T(a), ref: { cid: m[1] }, count: num((t.match(/([\d,]+)件/) || [])[1]), score: num((t.match(/\s(\d\.\d\d?)\s/) || [])[1]) });
    }
  } else if (/^\/companies\/\d+$/.test(path)) {
    // 会社のページ：本人かを確かめる所在地・業界と、総合評価・口コミ数
    out.kind = "company";
    const m = body.match(/(\S+業界)\s*\/\s*(\S+)/);
    out.company = { ref: { cid: path.split("/")[2] }, name: T(document.querySelector("h1")) || document.title.replace(/の転職[\s\S]*$/, ""), industry: m ? m[1] : "", place: m ? m[2] : "",
      score: num((body.match(/\n(\d\.\d\d?)\n/) || [])[1]), count: num((body.match(/評判\s*\n?\s*([\d,]+)/) || [])[1]) };
  } else if (/^\/companies\/\d+\/answers$/.test(path)) {
    out.kind = "reviews";
    const cid = path.split("/")[2];
    out.company = { ref: { cid }, name: document.title.replace(/の評判[\s\S]*$/, "") };
    for (const c of document.querySelectorAll('[class*="AnswerCard_container"]')) {
      const link = [...c.querySelectorAll('a[href*="/answers/"]')].map((a) => pathOf(a.href).match(/\/answers\/(\d+)$/)).find(Boolean);
      const aid = (c.innerText.match(/IDans-(\d+)/) || [])[1] || (link && link[1]); if (!aid) continue;
      // タグ：「20代後半・男性・正社員・経理・主任クラス」。年代・性別・雇用形態・役職（〜クラス）を外した残りの最後が職種
      const tags = [...c.querySelectorAll('[class*="AnswerCardProfileTags_wrap"] [class*="Tag_tag"]')].map(T);
      const role = tags.filter((x) => !/^\d0代|^(男性|女性)$|社員|契約|派遣|アルバイト|パート|業務委託|クラス$|役職なし|^その他$/.test(x)).pop() || "";
      // 評点：noscript の数字。無ければ星の塗りの幅から
      const ns = [...c.querySelectorAll("noscript")].map((n) => n.textContent.replace(/<[^>]*>/g, "").trim()).find((x) => /^\d(\.\d)?$/.test(x));
      const wrap = c.querySelector('[class*="RatingStar_ratingWrap"]'), fill = c.querySelector('[class*="RatingStar_filledStars"]');
      const rating = ns ? +ns : wrap && fill && parseFloat(wrap.style.width) ? Math.round((parseFloat(fill.style.width) / parseFloat(wrap.style.width)) * 50) / 10 : null;
      // 投稿日「2025.01.28」は道具が伏せるので「2025年1月」にして返す
      const d = c.innerText.match(/投稿日\s*(\d{4})\.(\d{1,2})/);
      out.items.push({ ref: { cid, aid }, extId: aid, role, rating, topic: T(c.querySelector('a[class*="H3Title_title"]')),
        posted: d ? `${d[1]}年${+d[2]}月` : T(c.querySelector('[class*="AnswerCardHeadBox_smallText"]')),
        who: tags.join("・"), text: clean(T(c.querySelector('[class*="AnswerCardMaskedReview_normalText"]'))) });
    }
    out.next = [...document.querySelectorAll("a")].some((a) => /^(›|次へ)$/.test(T(a)));
  }
  out.n = out.items.length;
  return out;
})();

// ==== syukatsu ====（就活会議の学生の選考体験記。検索 /companies/search・面接の体験記 /companies/番号/experiences/interview）
//   「口コミ・評判」（/word_mouths）は転職会議と同じ中身なので読まない
(() => {
  const T = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : "");
  const num = (s) => { const m = String(s || "").normalize("NFKC").replace(/,/g, "").match(/\d+(\.\d+)?/); return m ? +m[0] : null; };
  const clean = (s) => String(s || "").replace(/続きを(読む|見る)[（(][^）)]*[）)]/g, "").replace(/\s+/g, " ").trim().slice(0, 300);
  const pathOf = (h) => { try { return new URL(h, location.href).pathname; } catch { return ""; } };
  const path = location.pathname, body = document.body.innerText;
  const out = { site: "syukatsu", kind: "", company: {}, candidates: [], items: [], next: false, blocked: false };
  if (/^\/companies\/search/.test(path)) {
    out.kind = "search";
    out.total = num((body.match(/該当件数：\s*([\d,]+)\s*件/) || [])[1]);   // 0 なら載っていない（{ none: true } で送る）
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="/companies/"]')) {
      const m = pathOf(a.href).match(/^\/companies\/(\d+)$/); if (!m || seen.has(m[1])) continue; seen.add(m[1]);
      const t = a.innerText.replace(/\s+/g, " ");
      out.candidates.push({ name: t.replace(/\s\d\.\d[\s\S]*$/, "").trim(), ref: { cid: m[1] }, score: num((t.match(/\s(\d\.\d)\s/) || [])[1]),
        place: (t.match(/本社：\s*(\S+)/) || [])[1] || "", industry: (t.match(/業界：\s*(\S+)/) || [])[1] || "", size: (t.match(/従業員数：\s*(\S+)/) || [])[1] || "" });
    }
  } else if (/^\/companies\/\d+\/(experiences\/interview|screening_experiences|intern_experiences)/.test(path)) {
    out.kind = "reviews";
    const cid = path.split("/")[2];
    // 体験記が1件も無い会社は、URL はそのままでサイトの入口の中身が出る（題名が「【就活会議】…」）。そのときは noPage
    out.noPage = /^【就活会議】/.test(document.title);
    out.company = { ref: { cid }, name: out.noPage ? "" : (document.title.match(/^(.+?)の/) || [])[1] || "", score: num((body.match(/\n(\d\.\d)\n口コミ投稿数/) || [])[1]),
      count: num((body.match(/ES・体験記\((\d+)件\)/) || [])[1]), place: (body.match(/本社：\s*(\S+)/) || [])[1] || "", industry: (body.match(/業界：\s*(\S+)/) || [])[1] || "" };
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="_experiences/"]')) {
      const m = pathOf(a.href).match(/^\/companies\/\d+\/((?:screening|intern)_experiences\/(?:interview|entry_sheet))\/(\d+)$/); if (!m || seen.has(m[2])) continue; seen.add(m[2]);
      let box = a; while (box.parentElement && !box.querySelector("h2")) box = box.parentElement;
      const hs = [...box.querySelectorAll("h2 span")].map(T);   // 「27卒」「本選考 / 1次面接（オンライン面接）」「会社 / 職種」
      const co = hs.find((x) => / \/ /.test(x) && !/選考|インターン/.test(x)) || "";
      const stage = hs.find((x) => /選考|インターン/.test(x)) || "";
      out.items.push({ ref: { cid, eid: m[2], sect: m[1] }, extId: `${m[1].replace(/\W/g, "_")}_${m[2]}`, role: co.split(" / ").slice(1).join(" / "), rating: null,
        topic: `${hs.find((x) => /卒$/.test(x)) || ""} ${stage.replace(/^本選考 \/ /, "")}`.trim().slice(0, 20), posted: "",
        who: T(box.querySelector('[class*="offer-row"]')), text: clean(T(box.querySelector('[class*="main-text-container"] span'))) });
    }
    out.next = [...document.querySelectorAll("a")].some((a) => /^(次へ|›)$/.test(T(a)));
  }
  out.n = out.items.length;
  return out;
})();

// ==== indeed ====（検索 /companies/search。口コミ一覧 /cmp/名前/reviews は人の確認でまだ開けていない＝つくりは未確認）
//   人の確認（「追加認証が必要です」「しばらくお待ちください」）が出たら blocked。確認は押さない
(() => {
  const T = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : "");
  const num = (s) => { const m = String(s || "").normalize("NFKC").replace(/,/g, "").match(/\d+(\.\d+)?/); return m ? +m[0] : null; };
  const pathOf = (h) => { try { return new URL(h, location.href).pathname; } catch { return ""; } };
  const path = location.pathname, body = document.body.innerText;
  const out = { site: "indeed", kind: "", company: {}, candidates: [], items: [], next: false,
    blocked: /Security Check|Just a moment|しばらくお待ちください/i.test(document.title) || /追加認証が必要です|ロボットではありません/.test(body) };
  if (!out.blocked && /^\/companies\/search/.test(path)) {
    out.kind = "search";
    // 1社のカードに /cmp/名前・/reviews・/salaries・/jobs のリンクが並ぶ。同じ名前のリンクを全部含むいちばん小さいかたまりを1社とみなす
    const by = new Map();
    for (const a of document.querySelectorAll('a[href*="/cmp/"]')) {
      const m = pathOf(a.href).match(/^\/cmp\/([^/]+)/); if (!m) continue;
      if (!by.has(m[1])) by.set(m[1], []); by.get(m[1]).push(a);
    }
    for (const [s, as] of by) {
      let box = as[0]; while (box.parentElement && !as.every((x) => box.contains(x))) box = box.parentElement;
      const t = box.innerText.replace(/\s+/g, " ").trim();
      out.candidates.push({ name: t.split(/\s\d\.\d\s|\sクチコミ|\s給与/)[0].trim(), ref: { cmp: decodeURIComponent(s) }, score: num((t.match(/\s(\d\.\d)\s/) || [])[1]),
        count: num((t.match(/([\d,]+)件のクチコミ/) || [])[1]) || 0, industry: (t.match(/件のクチコミ\s(\S+)/) || [])[1] || "" });
    }
  } else if (!out.blocked && /^\/cmp\/[^/]+\/reviews/.test(path)) {
    out.kind = "reviews";
    const cmp = decodeURIComponent(path.split("/")[2]);
    out.company = { ref: { cmp }, name: T(document.querySelector("h1")).replace(/のクチコミ[\s\S]*$/, ""), count: num((body.match(/([\d,]+)\s*件のクチコミ/) || [])[1]) };
    for (const c of document.querySelectorAll('[data-tn-entitytype="reviewId"], [itemprop="review"], [data-testid="reviewCard"]')) {
      const id = c.getAttribute("data-tn-entityid") || c.getAttribute("data-review-id") || "";
      const author = T(c.querySelector('[itemprop="author"], [data-testid="reviewer"]'));   // 「営業（元従業員） - 東京都 - 2023年5月10日」
      const rv = c.querySelector('[itemprop="ratingValue"]');
      out.items.push({ ref: { cmp }, extId: id ? `in_${id}`.replace(/[^\w-]/g, "") : "", role: author.split(/[（(]| - /)[0].trim(), rating: rv ? num(rv.content || T(rv)) : null,
        topic: T(c.querySelector('[data-testid="title"], h2')).slice(0, 20), posted: (author.match(/\d{4}年\d{1,2}月/) || [])[0] || "", who: author,
        text: T(c.querySelector('[itemprop="reviewBody"], [data-testid="review-text"]')).slice(0, 300) });
    }
    out.next = !!document.querySelector('a[data-tn-element="next-page"], a[aria-label="次へ"]');
  }
  out.n = out.items.length;
  return out;
})();
