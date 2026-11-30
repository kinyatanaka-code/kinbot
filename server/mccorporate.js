// リードと直接結び付く記述だけを、架電前に確かめる候補として返す。
const normalize = (s) => String(s || "").normalize("NFKC").replace(/\(株\)/g, "株式会社").replace(/\(有\)/g, "有限会社").trim();
const nameKey = (s) => normalize(s).replace(/\s+/g, "").toLowerCase();
const omitLegalForm = (s) => s.replace(/^(株式会社|有限会社|合同会社)|(株式会社|有限会社|合同会社)$/g, "");

// 番号で同一法人を確かめたときだけ、閉鎖事由と承継先を企業調査に使う。
export async function corporateDetailByNumber(number) {
  if (!/^\d{13}$/.test(number) || !process.env.GBIZINFO_TOKEN) return null;
  const response = await fetch("https://info.gbiz.go.jp/hojin/v1/hojin/" + number, {
    headers: { "X-hojinInfo-api-token": process.env.GBIZINFO_TOKEN, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return null;
  const data = await response.json();
  const h = (data["hojin-infos"] || data.hojinInfos || []).find(row => String(row.corporate_number || row.corporateNumber) === number);
  if (!h) return null;
  return { corporate_number: number, official_name: h.name, close_cause: h.close_cause, successor_number: h.successor_corporate_number,
    employees: h.employee_number ? h.employee_number + "名" : "", founded: h.date_of_establishment,
    location: h.location, company_url: h.company_url, business: h.business_summary };
}

export function leadCorporateNumber(lead) {
  const number = (v) => {
    const s = normalize(v).replace(/[\s-]/g, "");
    return /^\d{13}$/.test(s) ? s : "";
  };
  if (lead.info?.corp) return number(lead.info.corp);
  const values = Object.entries(lead.data || {}).filter(([k]) => /^(?:法人番号|corporate_?number|houjin|corp_?no)(?:__c)?$/i.test(k));
  const ids = new Set(values.map(([, v]) => number(v)).filter(Boolean));
  return ids.size === 1 ? [...ids][0] : "";
}

export function corporateSignals(company, results, registry = null) {
  const name = normalize(company);
  if (!name) return [];
  const signals = new Map();
  function add(kind, evidence, url) {
    if (!signals.has(kind) && /^https?:\/\/[^\s]+$/i.test(url)) signals.set(kind, { kind, evidence, url });
  }
  if (registry && /^\d{13}$/.test(registry.corporate_number)) {
    const url = 'https://info.gbiz.go.jp/hojin/ichiran?hojinBango=' + registry.corporate_number;
    const current = nameKey(registry.official_name), listed = nameKey(name);
    if (current && current !== listed && omitLegalForm(current) !== listed && current !== omitLegalForm(listed)) {
      add("formerName", '登録名「' + company + '」／同じ法人番号の商号「' + registry.official_name + '」', url);
    }
    if (/合併/.test(registry.close_cause) || /^\d{13}$/.test(registry.successor_number)) {
      add("merger", [registry.close_cause, registry.successor_number && '承継先法人番号 ' + registry.successor_number].filter(Boolean).join("／"), url);
    }
    if (/破産手続|破産終結/.test(registry.close_cause)) add("bankruptcy", registry.close_cause, url);
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");
  const date = "(?:(?:\\d{4}年)?\\d{1,2}月\\d{1,2}日(?:付[けで]*|に)?[、,\\s]*)?";
  const subject = "(?:^|[\\s「【(、,:])" + escaped + "[」】]?\\s*(?:は|が|、|,|:|\\s)[、,\\s]*" + date;
  const target = "[「『]?[^。！？、,はがを]{1,55}?[」』]?";
  const completed = "(?:されました|された|しました|した|いたしました|(?=$))";
  const bankruptcy = "(?:(?:[^。、,はが]{1,30}?(?:地裁|裁判所)から)?破産(?:手続き?)?(?:の?開始決定|開始の決定)(?:を受け(?:ました|た)|(?=$))|自己破産を申請(?:しました|した|(?=$))|倒産(?:しました|した|(?=$)))";
  const rules = [
    ["formerName", new RegExp("(?:旧社名|旧商号|旧称|\\(旧)\\s*[:・]?\\s*" + escaped + "(?:$|[\\s)」、,】])|" + subject + "(?:社名|商号)を" + target + "(?:に|へ)変更(?:しました|した|いたしました)", "i")],
    ["merger", new RegExp(subject + "(?:" + target + "(?:と(?:企業統合|経営統合|合併)|に吸収合併|を吸収合併)|企業統合|経営統合|吸収合併)" + completed, "i")],
    ["bankruptcy", new RegExp(subject + bankruptcy, "i")],
  ];
  for (const result of results) {
    for (const field of [result.title, result.desc]) {
      for (const sentence of normalize(field).split(/[。！？\n]/)) {
        if (/予定|検討|可能性|見込|うわさ|噂|誤報|否定|取り消|取消|ではない|ではありません|事実は|していない|受けていない|という情報|という報道|した場合|したら|[?？]/.test(sentence)) continue;
        for (const [kind, rule] of rules) {
          const match = rule.exec(sentence);
          if (match) add(kind, sentence.slice(Math.max(0, match.index - 45), match.index + match[0].length + 65).trim(), result.url);
        }
      }
    }
  }
  return [...signals.values()];
}
