// mcats_html.js — 利用ATSの推定（ASUMO lib/ats → kinbot-for-mochica src/core/ats/html.ts を型だけ外して JS にしたもの。判定規則は変えていない。2026-11-30）
/**
 * ATS判定・公式LINE判定のための**軽量なHTML木**（正規表現の字句解析＋簡易な木組み）。
 *
 * poc の `ats-detect.js` / `line-official.js` は cheerio で
 *   ① リンクの祖先の class/id 連鎖（フッター共通導線かの判別）
 *   ② 親・祖父のテキスト（リンク周辺の文脈）
 *   ③ `<form>` の中の文字、`<a>` の中の `<img alt>`
 * を読んでいる。lib/fetchx/extract.ts（`<a href>` の列挙と可視テキスト）だけでは①②③が取れないので、
 * その上にこのファイルを足した。**cheerio は本番イメージに入れない**（第1次移植からの判断。
 * JS描画の情報は polite が静的取得しかしない時点で取れないので、DOM の完全性はここでは意味を持たない）。
 *
 * ── cheerio（parse5）と合わせてある点 ──────────────────────────────
 *   - テキストは**テキストノードを区切りなしで連結**する（`<li>A</li><li>B</li>` → "AB"）。
 *     タグを空白に置き換える htmlToText とはここが違う。poc の窓（±80字・電話の±45字）は
 *     この連結の文字数で測っているので、空白を足すと窓の端がずれる。
 *   - `script / style / noscript / iframe` の中身は**要素として解釈しない**（parse5 の raw text。
 *     `$('a[href]')` はその中を拾わない）。ただし cheerio の `.text()` はその文字を**含む**ので、
 *     textOf も含める（ASP.NET は本文全体を `<form>` で包み、先頭に script を置く。poc の
 *     「フォーム内テキスト先頭300字」はその script で埋まる——ここを落とすと判定がずれた）。
 *     本文テキスト（bodyText）は poc と同じく script/style/noscript/svg を除く。
 *   - `<template>` の中身は要素として読む（parse5＋cheerio は template の中の `<a>` も拾う）。
 *   - 木の組み方（暗黙の閉じ・スコープつきの終了タグ・書式要素の adoption agency と再構築・
 *     暗黙の tbody/body・CRLF の正規化・属性の読み方）は parseHtml の注記を参照。
 *   - コメントは本文として扱わない（cheerio も同じ。lib/fetchx/extract.ts の stripNonContent と同じ理由:
 *     コメントアウトされた旧フッタを拾うと、使われていない窓口を事実として出してしまう）。
 *
 * 完全な HTML5 木構築ではない。**判定に効くのは祖先の class/id とテキストの近さだけ**で、
 * そこが崩れない範囲の近似にとどめている。poc の取得キャッシュの実ページ3,000枚で cheerio 版と
 * 突き合わせ（2026-09-24）、動線判定（6000/6000）・公式LINE判定（3000/3000）・リンク抽出・ATS参照
 * （各3000/3000）が一致するまで差分を潰した（残りは公式LINEの根拠文に空白が1つ入る1ページだけ・判定は同じ）。
 * 判定規則は poc から移したテストで凍結している。
 */

/** 要素ノード。テキストは string で持つ（デコード済み）。 */

/** 中身をタグとして解釈しない要素（parse5 の raw text。文字参照も戻さない）。 */
const RAW_TEXT = new Set(["script", "style", "noscript", "iframe", "xmp", "noembed", "noframes"]);
/** 中身をタグとして解釈しないが、文字参照は戻す要素（escapable raw text）。 */
const RCDATA = new Set(["textarea", "title"]);
const VOID = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
/** 開いたときに開いている `<p>` を閉じる要素（HTML5 の "close a p element"）。 */
const CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div", "dl", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr",
  "main", "menu", "nav", "ol", "p", "pre", "search", "section", "summary", "table", "ul", "li", "dd", "dt",
  "listing", "plaintext", "xmp",
]);
/** HTML5 の「特別な」要素（終了タグの探索はここで止まる＝それより外の同名要素は閉じない）。 */
const SPECIAL = new Set([
  "address", "applet", "area", "article", "aside", "base", "basefont", "bgsound", "blockquote", "body", "br",
  "button", "caption", "center", "col", "colgroup", "dd", "details", "dir", "div", "dl", "dt", "embed",
  "fieldset", "figcaption", "figure", "footer", "form", "frame", "frameset", "h1", "h2", "h3", "h4", "h5",
  "h6", "head", "header", "hgroup", "hr", "html", "iframe", "img", "input", "keygen", "li", "link", "listing",
  "main", "marquee", "menu", "meta", "nav", "noembed", "noframes", "noscript", "object", "ol", "p", "param",
  "plaintext", "pre", "script", "search", "section", "select", "source", "style", "summary", "table", "tbody",
  "td", "template", "textarea", "tfoot", "th", "thead", "title", "tr", "track", "ul", "wbr", "xmp",
]);
/** 「スコープ」の境界（HTML5 "has an element in scope"）。 */
const SCOPE = new Set(["applet", "caption", "html", "table", "td", "th", "marquee", "object", "template"]);
const LIST_ITEM_SCOPE = new Set([...SCOPE, "ol", "ul"]);
const BUTTON_SCOPE = new Set([...SCOPE, "button"]);
const TABLE_SCOPE = new Set(["html", "table", "template"]);
/** `<li>` `<dd>` `<dt>` の開始で、前の同種を閉じに行くときに止まる要素（special のうち address/div/p 以外）。 */
const LIST_START_STOP = new Set([...SPECIAL].filter((t) => t !== "address" && t !== "div" && t !== "p"));
/** 終了タグを「スコープ内にあれば閉じる」扱いにする要素（ブロック）。それ以外は special で止まる探索。 */
const SCOPED_END = new Set([
  "address", "article", "aside", "blockquote", "button", "center", "details", "dialog", "dir", "div", "dl",
  "fieldset", "figcaption", "figure", "footer", "header", "hgroup", "listing", "main", "menu", "nav", "ol",
  "pre", "search", "section", "summary", "ul", "form", "dd", "dt", "h1", "h2", "h3", "h4", "h5", "h6",
  "applet", "marquee", "object",
]);
/** 書式要素（終了タグは adoption agency で閉じる）。 */
const FORMATTING = new Set(["a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u"]);
/** `<head>` の中に置いてよい要素。これ以外が来たら head を閉じて body を暗黙に開く（parse5 と同じ）。 */
const HEAD_OK = new Set(["base", "basefont", "bgsound", "link", "meta", "noframes", "script", "style", "template", "title", "noscript"]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
/** 書式要素の一覧に「区切り」を入れる要素（この中で開いた書式要素は外へ持ち越さない）。 */
const MARKER_TAGS = new Set(["applet", "object", "marquee", "template", "td", "th", "caption"]);
/** 表の構造そのもの（ここに直接来た空白では書式要素を開き直さない）。 */
const TABLE_STRUCT = new Set(["table", "tbody", "thead", "tfoot", "tr"]);
const TABLE_END = new Set(["tr", "td", "th", "tbody", "thead", "tfoot", "table", "caption"]);
/** 開始の前に書式要素を開き直さない要素（ブロック・表の構造・head の要素など。HTML5 の in body の規則）。 */
const NO_RECONSTRUCT = new Set([
  ...CLOSES_P, "textarea", "iframe", "noembed", "noscript", "base", "basefont", "bgsound", "link", "meta",
  "script", "style", "title", "template", "body", "html", "head", "frameset", "caption", "col", "colgroup",
  "tbody", "td", "tfoot", "th", "thead", "tr",
]);

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", yen: "¥", middot: "・", copy: "©", reg: "®",
  hellip: "…", ndash: "–", mdash: "—", laquo: "«", raquo: "»", times: "×", ensp: "\u2002", emsp: "\u2003",
  thinsp: "\u2009", bull: "•", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", rarr: "→", larr: "←",
  uarr: "↑", darr: "↓", trade: "™", deg: "°", plusmn: "±",
};

/** `;` が無くても戻す古い名前（HTML5 の legacy 文字参照のうち、ENTITIES にあるもの）。 */
const LEGACY = ["plusmn", "middot", "laquo", "raquo", "times", "nbsp", "quot", "copy", "amp", "reg", "yen", "deg", "lt", "gt"];

/**
 * 文字参照を戻す（lib/fetchx/extract.ts の decodeEntities と同じ表＋HTML5 の規則。nbsp は cheerio と同じ U+00A0）。
 *
 * HTML5 は `&#9662`（`;` なしの数値参照）や `&copy2025`（古い名前の `;` なし）も戻す。戻さないと
 * テキストの文字数が変わり、poc の「周辺300字」の窓から「新卒」が押し出された（実ページで確認）。
 * 属性値の中では `&copy=2` のような `;` なしの名前は戻さない（URL のクエリを壊さないための HTML5 の例外）。
 */
export function decodeEntities(s, inAttr = false) {
  if (!s || s.indexOf("&") < 0) return s;
  return s.replace(
    /&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z][a-zA-Z0-9]*)(;?))/g,
    (m, hex, dec, name, semi, offset, whole) => {
      if (hex) return safeCodePoint(parseInt(hex, 16), m);
      if (dec) return safeCodePoint(Number(dec), m);
      const key = String(name);
      if (semi) return ENTITIES[key] ?? ENTITIES[key.toLowerCase()] ?? m;
      const pre = LEGACY.find((n) => key.toLowerCase().startsWith(n));
      if (!pre) return m;
      const rest = key.slice(pre.length);
      if (inAttr && (rest.length > 0 || whole[offset + m.length] === "=")) return m;
      return ENTITIES[pre] + rest;
    }
  );
}
function safeCodePoint(n, fallback) {
  try {
    return String.fromCodePoint(n);
  } catch {
    return fallback;
  }
}

const WS = /[\t\n\f ]/;

/**
 * 開始タグを1つ読む（HTML5 のトークナイザの属性の状態遷移に合わせる）。`s[i]` は `<`。
 *
 * 正規表現で読まない理由: `<a class="x"href=https://…/">` のように**引用符なしの値に `"` が入る**
 * ページが実在し、正規表現だと `"` を引用の開始と読んで後続のタグまで1つのタグとして飲み込む
 * （実ページで確認。リンクが丸ごと消えた）。HTML5 では引用符が値の開始になるのは `=` の直後だけ。
 * @returns 読めなければ null（`<` の後が英字でない＝文字の `<`）
 */
function readStartTag(s, i) {
  let p = i + 1;
  if (!/[a-zA-Z]/.test(s[p] ?? "")) return null;
  const nameStart = p;
  while (p < s.length && !WS.test(s[p]) && s[p] !== "/" && s[p] !== ">") p++;
  const tag = s.slice(nameStart, p).toLowerCase();
  const attrs = {};
  let selfClosing = false;
  const setAttr = (name, value) => {
    const n = name.toLowerCase();
    if (!n || n in attrs) return; // 重複は最初の値（HTML5）
    attrs[n] = decodeEntities(value, true);
  };
  while (p < s.length) {
    const c = s[p];
    if (WS.test(c)) { p++; continue; }
    if (c === ">") return { tag, attrs, selfClosing, end: p + 1 };
    if (c === "/") {
      selfClosing = s[p + 1] === ">";
      p++;
      continue;
    }
    selfClosing = false;
    // 属性名（先頭の `=` も名前の一部。`"` `'` `<` も名前に入る＝HTML5 のパースエラー時の扱い）
    const ns = p;
    p++;
    while (p < s.length && !WS.test(s[p]) && s[p] !== "/" && s[p] !== ">" && s[p] !== "=") p++;
    const name = s.slice(ns, p);
    while (p < s.length && WS.test(s[p])) p++;
    if (s[p] !== "=") {
      setAttr(name, "");
      continue;
    }
    p++; // '='
    while (p < s.length && WS.test(s[p])) p++;
    const q = s[p];
    if (q === '"' || q === "'") {
      const close = s.indexOf(q, p + 1);
      if (close < 0) return null; // タグの途中で文書が終わった＝タグとしては捨てる（HTML5 eof-in-tag）
      setAttr(name, s.slice(p + 1, close));
      p = close + 1;
    } else if (q === ">") {
      setAttr(name, "");
    } else {
      const vs = p;
      while (p < s.length && !WS.test(s[p]) && s[p] !== ">") p++;
      setAttr(name, s.slice(vs, p));
    }
  }
  return null; // 閉じずに文書が終わった
}

// 終了タグ／コメント（`-->` のほか `--!>`・空コメント `<!-->` `<!--->` も閉じ＝HTML5）・宣言
const CLOSE_RE = /<\/([a-zA-Z][^\t\n\f />]*)[^>]*>/y;
const COMMENT_RE = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))/y;
const DECL_RE = /<(?:[!?]|\/(?![a-zA-Z]))[^>]*>/y;

/**
 * HTML を木にする。壊れた HTML でも例外は投げない（閉じ忘れは文書末で全部閉じる）。
 *
 * HTML5 の木構築のうち、ATS・LINE の判定（祖先の class/id・周辺テキスト）に効くものだけを再現する:
 *   - スコープつきの終了タグ（スコープ外の `</li>` 等は無視）
 *   - 暗黙の閉じ（`<p>` `<li>` `<dd>/<dt>` `<tr>/<td>` `<option>`）と暗黙の `<tbody>` `<tr>`
 *   - head/body の暗黙の開閉
 *   - 書式要素（a, b, font…）の **adoption agency** と **再構築**。
 *     例: `<b>…</div>\n<div><a href=#>` は、閉じ忘れの `<b>` が次の中身を包み直す（parse5 と同じ）。
 *     古い自作サイトは `<font>` `<b>` の閉じ忘れが普通にあり、リンクの祖先と周辺テキストがこれで変わる。
 * 仕様との差（判定への影響を実ページで確認できなかったもの）: テーブル内の文字の foster parenting、
 * adoption agency の内側ループでの他の書式要素の複製、`<nobr>` `<form>` の特例、`</br>` `</p>` の補完。
 */
export function parseHtml(html) {
  // HTML5 の入力ストリーム前処理（CRLF / 単独CR → LF）。parse5 も木を作る前にこれをする。
  // しないと Windows 改行のページで本文の文字数がずれ、電話の±45字窓などの端が動く。
  const s = String(html ?? "").replace(/\r\n?/g, "\n");
  const root = { tag: "#root", attrs: {}, parent: null, children: [] };
  const elements = [];
  const stack = [root];
  const cur = () => stack[stack.length - 1]; // 根は pop しないので空にならない
  const inForeign = () => stack.some((e) => e.tag === "svg" || e.tag === "math");

  /** 書式要素の「アクティブな一覧」（null は区切り＝td/th/caption 等に入ったところ）。 */
  const afe = [];
  const clearToMarker = () => {
    while (afe.length) {
      if (afe.pop() === null) break;
    }
  };
  /** スタックを i の手前まで下ろす（区切りを作る要素が閉じたら、書式の一覧もそこまで戻す）。 */
  const popTo = (i) => {
    for (let k = stack.length - 1; k >= i; k--) if (MARKER_TAGS.has(stack[k].tag)) clearToMarker();
    stack.length = i;
  };
  /** スタック上の最も近い tag を探し、そこまで閉じる（stopAt に当たったら閉じない）。 */
  const closeTo = (tag, stopAt) => {
    for (let i = stack.length - 1; i > 0; i--) {
      const t = stack[i].tag;
      if (t === tag) {
        popTo(i);
        return true;
      }
      if (stopAt && stopAt.has(t)) return false;
    }
    return false;
  };
  /** 開いている要素か（スタック上に居るか）。 */
  const openHas = (tag) => stack.some((e) => e.tag === tag);

  /** 要素を今の位置に差し込む（void でなければスタックに積む）。 */
  const insert = (tag, attrs, push) => {
    const el = { tag, attrs, parent: cur(), children: [] };
    cur().children.push(el);
    elements.push(el);
    if (push) stack.push(el);
    return el;
  };
  const sameAttrs = (a, b) => {
    const ka = Object.keys(a.attrs);
    return ka.length === Object.keys(b.attrs).length && ka.every((k) => a.attrs[k] === b.attrs[k]);
  };
  /** 書式要素を一覧に積む（同じ要素が区切りの後に3つあれば最古を外す＝Noah's Ark）。 */
  const pushFormatting = (el) => {
    let same = 0;
    let earliest = -1;
    for (let k = afe.length - 1; k >= 0; k--) {
      const e = afe[k];
      if (e === null) break;
      if (e.tag === el.tag && sameAttrs(e, el)) {
        same++;
        earliest = k;
      }
    }
    if (same >= 3) afe.splice(earliest, 1);
    afe.push(el);
  };
  /** 閉じ忘れの書式要素を開き直す（HTML5 "reconstruct the active formatting elements"）。 */
  const reconstruct = () => {
    if (!afe.length) return;
    const last = afe[afe.length - 1];
    if (last === null || stack.includes(last)) return;
    let k = afe.length - 1;
    while (k > 0) {
      const e = afe[k - 1];
      if (e === null || stack.includes(e)) break;
      k--;
    }
    for (; k < afe.length; k++) {
      const e = afe[k];
      afe[k] = insert(e.tag, { ...e.attrs }, true);
    }
  };

  /**
   * adoption agency（HTML5 の書式要素の閉じ方）。`<a>` の中にブロック要素がある形で効く:
   *   `<a href=X><div class=card><h2>新卒採用</h2><a href=X>…` / `<a href=X><div>…</a>…`
   * 「一番近い special な子孫（furthest block）を書式要素の外（共通の祖先）へ出し、
   * その中身を書式要素の複製で包み直す」を最大8回くり返す。これをしないと、a のテキスト・後続要素の祖先が
   * cheerio（parse5）と食い違う（実ページで確認: カード型リンクの文言が a に入る／入らない）。
   * @returns 書式要素として扱った（false なら "any other end tag" として処理する）
   */
  const adoptionAgency = (subject) => {
    if (cur().tag === subject && !afe.includes(cur())) {
      stack.pop();
      return true;
    }
    for (let iter = 0; iter < 8; iter++) {
      let fe = null;
      let feIdx = -1;
      for (let k = afe.length - 1; k >= 0; k--) {
        const e = afe[k];
        if (e === null) break;
        if (e.tag === subject) {
          fe = e;
          feIdx = k;
          break;
        }
      }
      if (!fe) return iter > 0;
      const ai = stack.lastIndexOf(fe);
      if (ai < 0) {
        afe.splice(feIdx, 1); // もう開いていない＝一覧から外すだけ
        return true;
      }
      for (let k = stack.length - 1; k > ai; k--) if (SCOPE.has(stack[k].tag)) return true; // スコープ外＝無視
      let fi = -1;
      for (let k = ai + 1; k < stack.length; k++) {
        if (SPECIAL.has(stack[k].tag)) {
          fi = k;
          break;
        }
      }
      if (fi < 0) {
        popTo(ai); // furthest block が無い＝素直に閉じる
        afe.splice(feIdx, 1);
        return true;
      }
      const fb = stack[fi];
      const ca = stack[ai - 1];
      // furthest block を共通の祖先の末尾へ移す
      if (fb.parent) fb.parent.children = fb.parent.children.filter((c) => c !== fb);
      fb.parent = ca;
      ca.children.push(fb);
      // 書式要素の複製で furthest block の中身を包む
      const clone = { tag: fe.tag, attrs: { ...fe.attrs }, parent: fb, children: fb.children };
      for (const c of clone.children) if (typeof c !== "string") c.parent = clone;
      fb.children = [clone];
      const at = elements.indexOf(fb);
      elements.splice(at < 0 ? elements.length : at + 1, 0, clone);
      afe[feIdx] = clone;
      stack.splice(ai, fi - ai + 1, fb, clone);
    }
    return true;
  };

  let headSeen = false;
  let bodyOpened = false;
  /** body が無いまま本文が始まったら暗黙に開く（parse5 と同じ。無いと本文が head/html 直下に落ちる）。 */
  const ensureBody = () => {
    if (bodyOpened) return;
    if (cur().tag === "head") stack.pop();
    // head の後（html 直下）か、html すら無い断片のときだけ暗黙の body を作る
    const top = cur().tag;
    if (top !== "html" && top !== "#root") return;
    if (!headSeen && top === "#root" && !openHas("html")) return; // 断片（html/head/body 無し）は根に置く
    insert("body", {}, true);
    bodyOpened = true;
  };
  /** 本文の位置か（head の中ではない）。書式要素の再構築は本文でだけ行う。 */
  const inBody = () => cur().tag !== "head" && !(headSeen && !bodyOpened && cur().tag === "html");

  let text = "";
  const flushText = () => {
    if (!text) return;
    // head の中・head の後に本文の文字が来たら body を暗黙に開く（空白だけならそのまま）
    if (!bodyOpened && /\S/.test(text) && (cur().tag === "head" || (headSeen && cur().tag === "html"))) ensureBody();
    // 閉じ忘れの書式要素は、次の文字の前に開き直される（表の構造の中の空白は除く）
    if (inBody() && !TABLE_STRUCT.has(cur().tag)) reconstruct();
    cur().children.push(decodeEntities(text));
    text = "";
  };

  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) {
      text += s.slice(i);
      break;
    }
    if (lt > i) text += s.slice(i, lt);
    i = lt;

    COMMENT_RE.lastIndex = i;
    if (s.startsWith("<!--", i) && COMMENT_RE.exec(s)) {
      i = COMMENT_RE.lastIndex;
      continue;
    }
    CLOSE_RE.lastIndex = i;
    const close = CLOSE_RE.exec(s);
    if (close) {
      flushText();
      i = CLOSE_RE.lastIndex;
      const tag = close[1].toLowerCase();
      // </body> </html> の後ろの内容も body に入る（HTML5）。ここで閉じると後続が根に落ちる。
      if (tag === "body" || tag === "html") continue;
      if (tag === "head") {
        closeTo("head");
        continue;
      }
      // 終了タグの閉じ方は HTML5 の規則に寄せる。**スコープ外の終了タグは無視する**——
      // 例: `<li>…<ul><li>…</li><!-- </li> --></li></ul>` の余分な `</li>` で外側の `<ul>` まで
      // 閉じてしまうと、以降のリンクの祖先（フッターかどうか）が全部ずれる（実ページで確認）。
      if (tag === "li") closeTo("li", LIST_ITEM_SCOPE);
      else if (tag === "p") closeTo("p", BUTTON_SCOPE);
      else if (HEADINGS.has(tag)) {
        // `</h3>` は開いている h1〜h6 のどれでも閉じる（`<h4>…</h3>` の書き間違いが実在する）
        for (let k = stack.length - 1; k > 0; k--) {
          if (HEADINGS.has(stack[k].tag)) {
            popTo(k);
            break;
          }
          if (SCOPE.has(stack[k].tag)) break;
        }
      }
      else if (TABLE_END.has(tag)) closeTo(tag, TABLE_SCOPE);
      else if (SCOPED_END.has(tag)) closeTo(tag, SCOPE);
      else if (FORMATTING.has(tag) && adoptionAgency(tag)) continue;
      else closeTo(tag, SPECIAL); // "any other end tag": special な要素より外の同名要素は閉じない
      continue;
    }
    const open = readStartTag(s, i);
    if (open) {
      flushText();
      i = open.end;
      const tag = open.tag;
      const attrs = open.attrs;
      // SVG の `<a xlink:href>` は parse5 が属性名を調整するので、cheerio の `a[href]` でも拾われる
      if (attrs["xlink:href"] !== undefined && attrs.href === undefined && (tag === "a" || inForeign())) attrs.href = attrs["xlink:href"];

      // html / head / body は1つずつ（2つ目の開始タグは無視＝parse5 は属性だけ足す）
      if (tag === "html" && openHas("html")) continue;
      if (tag === "head") {
        if (headSeen || bodyOpened) continue;
        headSeen = true;
      }
      if (tag === "body") {
        if (bodyOpened) continue;
        if (cur().tag === "head") stack.pop();
        bodyOpened = true;
      }
      // head の中（・head の後）に本文の要素が来たら、head を閉じて body を暗黙に開く
      if (tag !== "body" && tag !== "head" && tag !== "html" && !HEAD_OK.has(tag)
        && (cur().tag === "head" || (headSeen && !bodyOpened && cur().tag === "html"))) ensureBody();

      // 暗黙の閉じ（HTML5 の代表的な規則）
      if (CLOSES_P.has(tag)) closeTo("p", BUTTON_SCOPE);
      if (HEADINGS.has(tag) && HEADINGS.has(cur().tag)) stack.pop(); // 見出しの中の見出しは前を閉じる
      if (tag === "li") closeTo("li", LIST_START_STOP);
      if (tag === "dt" || tag === "dd") {
        closeTo("dt", LIST_START_STOP);
        closeTo("dd", LIST_START_STOP);
      }
      if (tag === "tr") {
        closeTo("tr", TABLE_SCOPE);
        // `<table>` 直下の `<tr>` には `<tbody>` が暗黙に入る（祖先の段数が変わる＝フッター判定の5段に効く）
        if (cur().tag === "table") insert("tbody", {}, true);
      }
      if (tag === "td" || tag === "th") {
        closeTo("td", new Set(["tr", ...TABLE_SCOPE]));
        closeTo("th", new Set(["tr", ...TABLE_SCOPE]));
        if (cur().tag === "table") insert("tbody", {}, true);
        if (cur().tag === "tbody" || cur().tag === "thead" || cur().tag === "tfoot") insert("tr", {}, true);
      }
      if (tag === "tbody" || tag === "thead" || tag === "tfoot") {
        for (const t of ["tbody", "thead", "tfoot"]) closeTo(t, TABLE_SCOPE);
      }
      if (tag === "option") closeTo("option", new Set(["select", "datalist"]));
      if (tag === "optgroup") {
        closeTo("option", new Set(["select"]));
        closeTo("optgroup", new Set(["select"]));
      }
      // `<a>` の入れ子は HTML5 では前の `<a>` を adoption agency で閉じてから開く
      if (tag === "a") {
        let prev = null;
        for (let k = afe.length - 1; k >= 0; k--) {
          const e = afe[k];
          if (e === null) break;
          if (e.tag === "a") {
            prev = e;
            break;
          }
        }
        if (prev) {
          adoptionAgency("a");
          const ia = afe.indexOf(prev);
          if (ia >= 0) afe.splice(ia, 1);
          const is = stack.indexOf(prev);
          if (is > 0) stack.splice(is, 1);
        }
      }
      // 閉じ忘れの書式要素は、次の要素の前に開き直される（ブロック要素・表の構造では行わない）
      if (inBody() && !NO_RECONSTRUCT.has(tag)) reconstruct();

      const isVoid = VOID.has(tag) || (open.selfClosing && inForeign());
      const raw = RAW_TEXT.has(tag) || RCDATA.has(tag);
      const el = insert(tag, attrs, !isVoid && !raw);
      if (FORMATTING.has(tag) && !isVoid) pushFormatting(el);
      if (MARKER_TAGS.has(tag) && !isVoid && !raw) afe.push(null);

      if (raw) {
        // 中身は閉じタグまで。タグとしては解釈しない（文字としては残す＝cheerio の .text() と同じ）
        const endRe = new RegExp(`</${tag}\\s*>`, "ig");
        endRe.lastIndex = i;
        const end = endRe.exec(s);
        const body = end ? s.slice(i, end.index) : s.slice(i);
        i = end ? endRe.lastIndex : s.length;
        if (body) el.children.push(RCDATA.has(tag) ? decodeEntities(body) : body);
      }
      continue;
    }
    DECL_RE.lastIndex = i;
    if (DECL_RE.exec(s)) {
      flushText();
      i = DECL_RE.lastIndex;
      continue;
    }
    // タグとして読めない `<`（「3<5」など）は文字として扱う
    text += "<";
    i++;
  }
  flushText();
  return { root, elements };
}

/** 文書順で tag に一致する要素（複数指定可）。 */
export function elementsByTag(doc, ...tags) {
  const set = new Set(tags.map((t) => t.toLowerCase()));
  return doc.elements.filter((e) => set.has(e.tag));
}

/** 属性値（無ければ undefined。空文字は空文字のまま返す＝cheerio の attr と同じ）。 */
export function attr(el, name) {
  return Object.prototype.hasOwnProperty.call(el.attrs, name) ? el.attrs[name] : undefined;
}

/** 子孫のテキストを連結する（cheerio の `.text()` 相当。区切りは足さない）。 */
export function textOf(node) {
  if (typeof node === "string") return node;
  if (node._text !== undefined) return node._text;
  let out = "";
  for (const c of node.children) out += typeof c === "string" ? c : textOf(c);
  node._text = out;
  return out;
}

/** 子孫のうち最初の tag 要素（`$(el).find(tag).first()` 相当）。 */
export function findFirst(el, tag) {
  for (const c of el.children) {
    if (typeof c === "string") continue;
    if (c.tag === tag) return c;
    const hit = findFirst(c, tag);
    if (hit) return hit;
  }
  return null;
}

/** 自分自身を含めて、最も近い tags の祖先（`$(el).closest('li,section,…')` 相当）。 */
export function closest(el, tags) {
  const set = new Set(tags);
  let cur = el;
  while (cur) {
    if (set.has(cur.tag)) return cur;
    cur = cur.parent;
  }
  return null;
}

/**
 * `<body>` のテキスト（`$('body').text()` 相当）。skip の要素の中は読まない
 * （poc は `$('script,style,noscript,svg').remove()` してから読んでいる）。
 * `<body>` が無い断片は根から読む（`<head>` の中だけは除く）。
 */
export function bodyText(doc, skip = ["script", "style", "noscript", "svg"]) {
  const body = doc.elements.find((e) => e.tag === "body") ?? doc.root;
  const skipSet = new Set([...skip, "head"]);
  const walk = (n) => {
    if (typeof n === "string") return n;
    if (n !== body && skipSet.has(n.tag)) return "";
    let out = "";
    for (const c of n.children) out += walk(c);
    return out;
  };
  return walk(body);
}
