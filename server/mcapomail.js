// アポ獲得後に先方へ送る「当日の案内」（Zoom の URL）のメールの文面と署名（2026-12-01 福井さん）。
//   「アポ獲得者の Gmail から自動送信」「メール本文に MOCHICA の名前を入れない」「署名は MOCHICA 事業部の型で、
//   名前・メール・電話を本人のものに」「担当 FS を CC に」と決まったもの。送る・下書きにするのは server/mccall.js の afterApo。
//   ここは DB も Google も使わない文字づくりだけ（試験 dev/mcapomail_check.mjs で中身を確かめられるように）。
import { foldPersonName } from "./mcname.js";   // 名簿の名前と同じ人かを比べる（異体字・空白をそろえる）

export const APO_MAIL_SUBJECT = "【ご案内】お打ち合わせ日程について（{自社名}）";
// 本文は福井さんが渡したテンプレートのまま（2026-12-01「このテンプレートを崩さずに適応して」）。言い回し・改行・空行を変えない。
//   段落の間・署名の中の区切りは空行1つ。本文に「MOCHICA」は書かない。
//   （2026-12-10 福井さん：前は渡された文面どおり空行2つ・4つにしていたが、貼り付けで改行が倍になっていたもので、
//    お客さんに「謎の空行」が届いていた。空行1つに直した）
//   段落ごとに持ち、中身が空になった段落（FS が自分で取ったアポの「当日は〜が担当」など）は、前後の空行ごと消す
//   （1行だけ消すと空行が4つ続いて、型が崩れるため）。
//   書き出しは3通り：電話で取った人が送る／メールの日程調整から／FS が送る（ほかの人が取ったアポの下書き）
export const APO_MAIL_GAP = "\n\n";
export const APO_MAIL_PARAS = [
  ["{会社名}", "{お客様名}様"],
  ["いつも大変お世話になっております。", "{名乗り}でございます。"],
  ["{お礼の書き出し}", "誠にありがとうございました。"],
  ["{担当の紹介}"],
  ["それでは、お打ち合わせの日程につきまして、", "下記のとおりご案内いたします。"],
  ["【日時】{商談日時}", "【形式】Web会議（Zoom）", "{ZoomURL}", "{ミーティングID}", "{パスコード}", "{FSの携帯}"],
  ["当日は、{お客様名}様の現在の新卒採用の状況をお伺いさせていただき、", "市況のトレンドも含めてご案内いたします。"],
  ["少しでも有意義なお時間となるよう準備してまいりますので、", "お話出来ることを楽しみにしております。", "当日はどうぞよろしくお願いいたします。"],
  ["{署名}"],
].map((lines) => lines.join("\n"));

// 部署の電話（みんな共通）。2行目には本人の携帯を入れる（登録が無ければ2行目は出さない）
export const MC_DEPT_TEL = "03-6756-0421";

// {キー} を埋める。差し込みだけの行が空になったら、その行を消す（{FSの携帯} が無い人は行ごと出さない）
export function fillApoMail(tpl, vars) {
  return String(tpl).split("\n").flatMap((line) => {
    const keys = [...line.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]).filter((k) => k in vars);
    const t = line.replace(/\{([^{}]+)\}/g, (w, k) => (k in vars ? String(vars[k] ?? "") : w));
    return keys.length && !t.trim() ? [] : [t];
  }).join("\n");
}
// 本文：段落を埋めて、空になった段落を消してから、空行2つでつなぐ
export function fillApoBody(vars, paras = APO_MAIL_PARAS) {
  return paras.map((p) => fillApoMail(p, vars)).filter((p) => p.trim()).join(APO_MAIL_GAP);
}

// ---- フリガナ → ローマ字（ヘボン式・パスポートの書き方。コウジ → Koji のように長い音は書かない）----
//   署名の「山田　光治/Koji　Yamada」のローマ字を、フリガナから作る（本人が「自分の署名・名乗り」で直せる）
const K1 = { ア: "a", イ: "i", ウ: "u", エ: "e", オ: "o", カ: "ka", キ: "ki", ク: "ku", ケ: "ke", コ: "ko", サ: "sa", シ: "shi", ス: "su", セ: "se", ソ: "so",
  タ: "ta", チ: "chi", ツ: "tsu", テ: "te", ト: "to", ナ: "na", ニ: "ni", ヌ: "nu", ネ: "ne", ノ: "no", ハ: "ha", ヒ: "hi", フ: "fu", ヘ: "he", ホ: "ho",
  マ: "ma", ミ: "mi", ム: "mu", メ: "me", モ: "mo", ヤ: "ya", ユ: "yu", ヨ: "yo", ラ: "ra", リ: "ri", ル: "ru", レ: "re", ロ: "ro", ワ: "wa", ヲ: "o", ン: "n",
  ガ: "ga", ギ: "gi", グ: "gu", ゲ: "ge", ゴ: "go", ザ: "za", ジ: "ji", ズ: "zu", ゼ: "ze", ゾ: "zo", ダ: "da", ヂ: "ji", ヅ: "zu", デ: "de", ド: "do",
  バ: "ba", ビ: "bi", ブ: "bu", ベ: "be", ボ: "bo", パ: "pa", ピ: "pi", プ: "pu", ペ: "pe", ポ: "po", ヴ: "vu",
  ァ: "a", ィ: "i", ゥ: "u", ェ: "e", ォ: "o", ャ: "ya", ュ: "yu", ョ: "yo" };
const K2 = { キャ: "kya", キュ: "kyu", キョ: "kyo", シャ: "sha", シュ: "shu", ショ: "sho", チャ: "cha", チュ: "chu", チョ: "cho", ニャ: "nya", ニュ: "nyu", ニョ: "nyo",
  ヒャ: "hya", ヒュ: "hyu", ヒョ: "hyo", ミャ: "mya", ミュ: "myu", ミョ: "myo", リャ: "rya", リュ: "ryu", リョ: "ryo", ギャ: "gya", ギュ: "gyu", ギョ: "gyo",
  ジャ: "ja", ジュ: "ju", ジョ: "jo", ヂャ: "ja", ヂュ: "ju", ヂョ: "jo", ビャ: "bya", ビュ: "byu", ビョ: "byo", ピャ: "pya", ピュ: "pyu", ピョ: "pyo",
  ティ: "ti", ディ: "di", ファ: "fa", フィ: "fi", フェ: "fe", フォ: "fo", ウィ: "wi", ウェ: "we", ウォ: "wo", シェ: "she", ジェ: "je", チェ: "che" };
export function kanaToRomaji(s) {
  // ひらがなはカタカナにそろえてから読む
  const k = String(s || "").normalize("NFKC").replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  let out = "";
  for (let i = 0; i < k.length; i++) {
    const two = K2[k.slice(i, i + 2)], c = k[i];
    if (c === "ッ") { const nx = K2[k.slice(i + 1, i + 3)] || K1[k[i + 1]] || ""; out += nx.startsWith("ch") ? "t" : nx[0] || ""; continue; }
    if (c === "ー") continue;   // 長い音は書かない（パスポートの書き方）
    if (two) { out += two; i++; continue; }
    if (K1[c] !== undefined) { out += K1[c]; continue; }
    if (/[A-Za-z]/.test(c)) { out += c.toLowerCase(); continue; }
    return "";   // 読めない字（漢字など）が混ざっていたら作らない（間違ったローマ字を署名に出さないため）
  }
  // 長い音（ou・uu・oo）は1字に（コウジ → Koji、ユウキ → Yuki、オオタ → Ota）
  out = out.replace(/ou/g, "o").replace(/uu/g, "u").replace(/oo/g, "o");
  return out ? out[0].toUpperCase() + out.slice(1) : "";
}
// 「ヤマダ コウジ」→「Koji　Yamada」（名・姓の順。署名の見本と同じ全角の空白）。姓と名が分けられなければ作らない
export function romajiName(kana) {
  const p = String(kana || "").normalize("NFKC").trim().split(/\s+/).filter(Boolean);
  if (p.length !== 2) return "";
  const [sei, mei] = p.map(kanaToRomaji);
  return sei && mei ? `${mei}　${sei}` : "";
}
// 「山田 光治」「山田光治」→「山田　光治」（名字が分かれば間に全角の空白）
export function kanjiName(name, sei = "") {
  const n = String(name || "").trim();
  const p = n.split(/[\s　]+/).filter(Boolean);
  if (p.length >= 2) return `${p[0]}　${p.slice(1).join("")}`;
  if (sei && n.startsWith(sei) && n.length > sei.length) return `${sei}　${n.slice(sei.length)}`;
  return n;
}
// 電話番号は数字とハイフンだけにする（署名に変な文字が入らないように）
const telText = (t) => String(t || "").normalize("NFKC").replace(/[^\d-]/g, "").slice(0, 20);

// ---- 署名のローマ字・携帯の取得元をそろえる（2026-12-07 福井さん「MOCHICALL を正のままにし、空のときだけメンバー管理の値を使う」）----
//   同じ人のローマ字・携帯が、MOCHICALL（settings.mcSenders）とメンバー管理（nameRoman・phone）の2か所にあった。
//   決め方の順番：① MOCHICALL に本人・管理者が入れた値（今出ている署名はこれまでどおり変えない）
//     → ② メンバー管理の値（人が入れた値なので、機械が作る③より信用できる）
//     → ③ 今までの自動（ローマ字＝フリガナから作る／携帯＝署名の「携帯」の行）
//   メンバー管理の値は、署名に入れる形に整えて使う。形が足りないもの（姓と名が分かれていないローマ字・携帯らしくない番号）は
//   使わず③に回す（足りない形を入れると、今は③で送れている人の案内メールが送れなくなるため）。
const romajiFix = (s) => String(s || "").normalize("NFKC").replace(/[^A-Za-z\s'-]/g, "").trim().replace(/\s+/g, "　").slice(0, 40);
const mobileLike = (t) => /^0[789]0-?\d{4}-?\d{4}$/.test(telText(t));   // 携帯の番号（070・080・090）。固定電話は携帯の欄に入れない
export function pickRomajiMobile({ own = {}, mem = {}, kana = "", sigMobile = "" } = {}) {
  const ownRo = String(own.romaji || "").trim(), ownMb = String(own.mobile || "").trim();
  const memRo = (() => { const r = romajiFix(mem.nameRoman); return r.includes("　") ? r : ""; })();
  const memMb = mobileLike(mem.phone) ? telText(mem.phone) : "";
  const same = (a, b) => a.replace(/[\s　]+/g, "").toLowerCase() === b.replace(/[\s　]+/g, "").toLowerCase();
  const autoRo = romajiName(kana);
  const romaji = ownRo || memRo || autoRo;
  const mobile = ownMb || memMb || sigMobile || "";
  return {
    romaji, romajiOwn: !!ownRo, mobile,
    romajiFrom: ownRo ? "mochicall" : memRo ? "member" : autoRo ? "auto" : "",
    mobileFrom: ownMb ? "mochicall" : memMb ? "member" : sigMobile ? "auto" : "",
    // 両方に入っていて食い違う人（直すのは MOCHICALL の欄。メンバー管理は読むだけ）
    romajiConflict: !!(ownRo && memRo && !same(ownRo, memRo)),
    mobileConflict: !!(ownMb && memMb && telText(ownMb).replace(/-/g, "") !== memMb.replace(/-/g, "")),
    memRomaji: memRo, memMobile: memMb,
  };
}

// 署名（福井さんが渡した MOCHICA 事業部の型。区切りの空行は1つ（2026-12-10）・「総合情報サイト」の後ろの全角の空白も渡されたまま）。
//   名前・ローマ字・メール・携帯だけを送る本人のものに置き換える
const SIG_GAP = [""];
// ローマ字の名と姓の間は、型どおり全角の空白1つ（「Shunya　Adachi」。半角で入れられても型を崩さない）
export const romajiText = (s) => String(s || "").normalize("NFKC").trim().replace(/\s+/g, "　");
export function apoMailSig({ name = "", sei = "", romaji = "", email = "", mobile = "" } = {}) {
  const nm = kanjiName(name, sei), ro = romajiText(romaji), mb = telText(mobile);
  return [
    "■ Information ━━━━━━━━━━━━━━━━━━━━━━━━━■",
    "□LINEでコミュニケーションがとれる新しい採用管理ツール",
    "MOCHICA　https://official.mochica.jp/",
    ...SIG_GAP,
    "□最新の新卒採用情報を　新卒採用担当者のための総合情報サイト　",
    "新卒WATCH　https://shinsotsu-watch.com",
    ...SIG_GAP,
    "□私たちのサービス",
    "サービスの詳細　https://www.neo-career.co.jp/service_category/newgrad/",
    ...SIG_GAP,
    "■Neo Career ━━━━━━━━━━━━━━━━━━━━━━━━━━■",
    "株式会社ネオキャリア",
    "事業開発本部　MOCHICA事業部",
    ro ? `${nm}/${ro}` : nm,
    ...SIG_GAP,
    `E-mail：${email}`,
    "URL：http://www.neo-career.co.jp",
    `Phone：${MC_DEPT_TEL}`,
    ...(mb && mb !== MC_DEPT_TEL ? [`               ${mb}`] : []),   // 携帯の登録が無い人は2行目を出さない
    "■ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━■",
  ].join("\n");
}

// 商談の日時「12月9日(水) 9:00〜9:45」（渡されたテンプレートのとおり、時は 0 を付けない）
export function apoWhenText(start, end) {
  const j = (d) => new Date(new Date(d).getTime() + 9 * 3600e3);
  const hm = (d) => { const x = j(d); return `${x.getUTCHours()}:${String(x.getUTCMinutes()).padStart(2, "0")}`; };
  const s = j(start);
  return `${s.getUTCMonth() + 1}月${s.getUTCDate()}日(${"日月火水木金土"[s.getUTCDay()]}) ${hm(start)}〜${end ? hm(end) : ""}`;
}

// 件名と本文を作る。
//   sender：送る人（{ nanori, sei, company, name, romaji, email, mobile }）
//   who：  "setter"＝アポを取った人が送る（自動送信）／"fs"＝担当 FS が送る（下書き）
//   fsSei：担当 FS の名字（取った人が送るとき「当日は、弊社の○○が担当」）。setterSei：取った人の名字（FS が送るとき）
//   fsMobile：担当 FS の社用携帯（Zoom の URL の下に書く。登録が無ければ行ごと出さない）
export function apoMailText({ company = "", person = "", sender = {}, who = "setter", fsSei = "", setterSei = "", sameAsFs = false, byMail = false, when = "", room = "", fsMobile = "", zoomPass = "" }) {
  const thanks = byMail ? "お忙しいところ弊社からのメールをご確認いただき、"
    : who === "fs" && setterSei && !sameAsFs ? `先ほどは弊社${setterSei}からのお電話にご対応いただき、` : "先ほどはお電話にご対応いただき、";
  const intro = sameAsFs ? "" : who === "setter" ? (fsSei ? `当日は、弊社の${fsSei}が担当させていただきます。` : "")
    : setterSei ? `当日は、${setterSei}に代わりまして私が担当させていただきます。` : "";
  // 社名は型どおり「株式会社ネオキャリア」に固定し、名乗りは「株式会社ネオキャリアの{姓}」（2026-12-03 福井さん「フォーマット厳守」。
  //   前はフォームの設定の社名を使っていて、そこが変わると件名・名乗りが型からずれた）
  const vars = {
    "会社名": company, "お客様名": person || "ご担当者", "名乗り": sender.sei ? `${OUR_COMPANY}の${sender.sei}` : OUR_COMPANY, "自社名": OUR_COMPANY,
    "お礼の書き出し": thanks, "担当の紹介": intro, "商談日時": when, "ZoomURL": room, "FSの携帯": telText(fsMobile),
    // ミーティングID は会議室 URL から作る。パスコードは Zoom から取れたときだけ（無ければ行ごと出さない）
    "ミーティングID": zoomIdLine(room), "パスコード": zoomPassLine(zoomPass),
    "署名": apoMailSig({ name: sender.name, sei: sender.sei, romaji: sender.romaji, email: sender.email, mobile: sender.mobile }),
  };
  return { subject: fillApoMail(APO_MAIL_SUBJECT, vars), bodyText: fillApoBody(vars) };
}
// ---- 前日リマインド（2026-12-15 福井さん「前日リマインドメールを送れるようにして」）----
//   案内メールと同じ人（アポを取った人の Gmail・担当 FS を CC）から、商談の前の日の朝8時に送る。
//   案内メールのスレッドが見つかれば、その返信（件名「Re: 【ご案内】…」）として送る。先方は前のメールと並んで見られ、
//   返信も同じスレッドに来るので、アポイントのタブの「先方の返信」（server/mcaporeply.js）でそのまま拾える。
//   スレッドが見つからないときは、下の件名で新しく送る。本文の書き方・署名は案内メールの型（MOCHICA の名前は書かない）にそろえる。
export const APO_REMIND_SUBJECT = "【リマインド】{いつ}のお打ち合わせについて（{自社名}）";
export const APO_REMIND_PARAS = [
  ["{会社名}", "{お客様名}様"],
  ["いつも大変お世話になっております。", "{名乗り}でございます。"],
  ["{いつ}のお打ち合わせにつきまして、", "あらためてご案内いたします。"],
  ["【日時】{商談日時}", "【形式】Web会議（Zoom）", "{ZoomURL}", "{ミーティングID}", "{パスコード}", "{FSの携帯}"],
  ["お時間になりましたら、上記URLよりご入室ください。", "ご都合が変わられた場合は、お手数ですが本メールにご返信ください。"],
  ["{担当の紹介}"],
  ["{お客様名}様とお話出来ることを楽しみにしております。", "当日はどうぞよろしくお願いいたします。"],
  ["{署名}"],
].map((lines) => lines.join("\n"));
// 「明日」か「12月21日(月)」か。送る日（today＝日本時間の YYYY-MM-DD）の次の日なら「明日」。金曜に月曜の分を送るときは日付で書く
export function apoRemindWhen(start, today) {
  const j = new Date(new Date(start).getTime() + 9 * 3600e3);
  const day = j.toISOString().slice(0, 10);
  const [y, m, d] = String(today || "").split("-").map(Number);
  const next = y ? new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10) : "";
  return day === next ? "明日" : `${j.getUTCMonth() + 1}月${j.getUTCDate()}日(${"日月火水木金土"[j.getUTCDay()]})`;
}
// 件名と本文。引数は apoMailText と同じ（送るのはいつも取った人なので who は無い）。today は送る日（日本時間）。
//   replyTo＝案内メールの件名（スレッドの返信にするとき。「Re: 」を付けて同じ件名にしないと、Gmail が同じスレッドにまとめない）
export function apoRemindText({ company = "", person = "", sender = {}, fsSei = "", sameAsFs = false, when = "", start = null, today = "", room = "", fsMobile = "", zoomPass = "", replyTo = "" }) {
  const itsu = apoRemindWhen(start, today);
  const vars = {
    "会社名": company, "お客様名": person || "ご担当者", "名乗り": sender.sei ? `${OUR_COMPANY}の${sender.sei}` : OUR_COMPANY, "自社名": OUR_COMPANY,
    "いつ": itsu, "商談日時": when, "ZoomURL": room, "FSの携帯": telText(fsMobile),
    "ミーティングID": zoomIdLine(room), "パスコード": zoomPassLine(zoomPass),
    "担当の紹介": sameAsFs || !fsSei ? "" : `当日は、弊社の${fsSei}が担当させていただきます。`,
    "署名": apoMailSig({ name: sender.name, sei: sender.sei, romaji: sender.romaji, email: sender.email, mobile: sender.mobile }),
  };
  const re = String(replyTo || "").trim();
  return { subject: re ? (/^re:/i.test(re) ? re : `Re: ${re}`) : fillApoMail(APO_REMIND_SUBJECT, vars), bodyText: fillApoBody(vars, APO_REMIND_PARAS) };
}
// 前日リマインドを送る日と、その日に送る商談の範囲（日本時間）。now は Date。
//   平日は次の日の商談。金曜は土・日・月の商談をまとめて送る（土日は送らない。土日の朝に先方へメールを出さないため）。
//   返す from・to は UTC の Date（to は含まない）。土日は null
export function apoRemindRange(now) {
  const j = new Date(now.getTime() + 9 * 3600e3);
  const wd = j.getUTCDay();
  if (wd === 0 || wd === 6) return null;
  const y = j.getUTCFullYear(), m = j.getUTCMonth(), d = j.getUTCDate();
  const days = wd === 5 ? 3 : 1;
  return { today: new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10),
    from: new Date(Date.UTC(y, m, d + 1) - 9 * 3600e3), to: new Date(Date.UTC(y, m, d + 1 + days) - 9 * 3600e3) };
}

// ---- Zoom のミーティングID・パスコード（2026-12-10 福井さん「アポ取ったときのメール zoom の ID とパスワードをデフォルトで」）----
//   URL を開けない・アプリから番号で入りたい先方のために、URL の下に書く。
//   ID は会議室 URL の /j/数字 から作る（URL が無い・形が違うときは行ごと出さない）。
//   パスコードは URL の pwd= からは分からない（暗号化された別のもの）ので、Zoom から取れたときだけ書く
export function zoomMeetingId(room) {
  const m = String(room || "").match(/zoom\.us\/(?:j|my|s)\/(\d{9,12})(?:[?#/]|$)/);
  if (!m) return "";
  const d = m[1];
  return d.length === 11 ? `${d.slice(0, 3)} ${d.slice(3, 7)} ${d.slice(7)}` : d.length === 10 || d.length === 9 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : d;
}
export const zoomIdLine = (room) => { const id = zoomMeetingId(room); return id ? `ミーティングID：${id}` : ""; };
// パスコードは英数字と記号の短いものだけ（変な値をお客様に出さないため）
export const zoomPassLine = (p) => { const t = String(p || "").trim(); return /^[\x21-\x7e]{1,32}$/.test(t) ? `パスコード：${t}` : ""; };

// ---- インターン生の署名を MOCHICA 事業部に（2026-12-10 福井さん「インターン生のメール署名 事業開発部→MOCHICA事業部 TEL：03-5908-8405→03-6756-0421」）----
//   インターン生の署名は、福井さんの署名（事業開発本部 事業開発部・新宿本社の電話）を写して作られていて、
//   MOCHICALL から送る資料・日程調整などのメールに、MOCHICA 事業部ではない部署と電話が出ていた。
//   保存してある署名は書き換えず、送るとき・画面に出すときに直す（直した署名を本人が保存すれば、そのまま残る）
export function mcInternSig(sig) {
  return String(sig || "")
    .replace(/事業開発本部[ \t　]*事業開発部/g, "事業開発本部　MOCHICA事業部")
    .replace(/事業開発部/g, "MOCHICA事業部")
    .replace(/03[-‐－ー―]?5908[-‐－ー―]?8405/g, MC_DEPT_TEL);
}
export const OUR_COMPANY = "株式会社ネオキャリア";
// 型どおりに送るのに足りないもの（2026-12-03 福井さん「以下フォーマット厳守するようにして」）。
//   kinbot の名前に空白が無い人（「森康晴」など）は姓と名を分けられず、名乗り・担当の紹介・署名がフルネームになって型から外れていた。
//   sender・fs は senderOf の形（seiSure＝姓が本人の入力・名前の空白・名簿の苗字で確かに分かる）。fs が null なら FS の名乗りが読めなかった
//
// 2026-12-10 福井さん「必要項目なくしてメール送れるようにする」：姓・ローマ字が無いだけで案内メールが止まり、
//   商談の当日に先方へ URL が届かないほうが困るので、送るのを止めるのは「会議室 URL が無い」ときだけにした。
//   姓が分からなければ名乗り・署名はフルネーム、ローマ字が無ければ署名はローマ字なしで送る。
//   姓・ローマ字の足りないもの（apoMailGaps）は、管理者の画面で「足りない」として見せ続ける（入れれば型どおりに戻る）。
export function apoMailMissing({ sender = {}, fs = null, fsName = "", sameAsFs = false, room = "" } = {}) {
  const nm = (s, d) => String((s && s.name) || d || "").trim();
  return /^https:\/\/\S+$/.test(String(room || "").trim()) ? [] : [`${sameAsFs ? nm(sender, "アポを取った人") : nm(fs, fsName || "担当 FS")}さんの会議室 URL`];
}
// 型どおりにするには足りないが、送るのは止めないもの（姓・姓と名の区切り・ローマ字・担当 FS の姓）
export function apoMailGaps({ sender = {}, fs = null, fsName = "", sameAsFs = false } = {}) {
  const miss = [];
  const nm = (s, d) => String((s && s.name) || d || "").trim();
  const me = nm(sender, "アポを取った人");
  if (!sender.seiSure || !sender.sei) miss.push(`${me}さんの姓`);
  else if (!kanjiName(sender.name, sender.sei).includes("　")) miss.push(`${me}さんの姓と名の区切り（名前が姓から始まっていません）`);
  if (!romajiText(sender.romaji).includes("　")) miss.push(`${me}さんのローマ字`);
  // 携帯は足りないものに数えない（2026-12-09 福井さん「電話番号不要でアポメールを送れるように」。署名の携帯の行は登録が無ければ出さない）
  if (!sameAsFs) {
    const f = nm(fs, fsName || "担当 FS");
    if (!fs) miss.push(`${f}さんの名乗り`);
    else if (!fs.seiSure || !fs.sei) miss.push(`${f}さんの姓`);
  }
  return miss;
}
// 名簿（mcdash.js MCDASH_ROSTER）に苗字があれば、空白の無い名前（「岩浪大己」）から姓を取る（2026-12-10）。
//   名簿のフルネームと同じ人で、名前が本当にその苗字から始まるときだけ（違う人の苗字を名乗らないため）
export function rosterSei(name, roster = []) {
  const n = String(name || "").normalize("NFKC").trim();
  if (!n || /[\s　]/.test(n)) return "";
  for (const p of roster || []) {
    const sur = String((p && p.name) || "").normalize("NFKC").trim(), full = String((p && (p.sf || p.key)) || "");
    if (sur && n.length > sur.length && n.startsWith(sur) && foldPersonName(full) === foldPersonName(n)) return sur;
  }
  return "";
}
// 本文のうち署名より上（「MOCHICA を書かない」を確かめる範囲）
export const bodyAboveSig = (t) => String(t || "").split("■ Information")[0];
