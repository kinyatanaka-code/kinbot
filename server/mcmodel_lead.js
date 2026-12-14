// リード（架電先）の形。なぜ：リードを作る所（BALES・CSV・DOC・SF）ごとに、会社名・電話・担当者の取り出し方と
// addLeadUnique に渡す形（cols）が別々に書かれ、13 か所に散らばっていたため。ここで「作る → 検証 → DB に渡す形」を1か所にする。
// DB は持たない（リポジトリ mcmodel_leadrepo.js が受け持つ）。
import { PhoneNumber } from "./mcmodel_phone.js";
import { CompanyName } from "./mcmodel_company.js";
import { LeadSource } from "./mcmodel_leadsource.js";
import { McStage } from "./mcmodel_stage.js";
import { Temperature } from "./mcmodel_temperature.js";
import { OwnerName } from "./mcmodel_owner.js";
import { digitsOnly } from "./mcmodel_text.js";
import { leadFields } from "./mcmql.js";

/** HTML タグを落として、前後の空白を切り、長さを制限する（mccall.js の clip と同じ） */
export const clip = (v, n = 400) => String(v ?? "").replace(/<[^>]*>/g, "").trim().slice(0, n);

/** SF のリードの Id（00Q＋12〜15 文字）。形が違うものは「つながっていない」（mccuts・mchist で別々の規則だったものを1つに） */
const SF_LEAD_ID = /^00Q[0-9A-Za-z]{12,15}$/;
export class SfLink {
  constructor(leadId = "", acctId = "") { this.leadId = leadId; this.acctId = acctId; Object.freeze(this); }
  static of(leadId, acctId = "") { const l = String(leadId ?? "").trim(); return new SfLink(SF_LEAD_ID.test(l) ? l : "", String(acctId ?? "").trim()); }
  get isLinked() { return this.leadId !== "" || this.acctId !== ""; }
}
SfLink.NONE = Object.freeze(new SfLink());

export class Contact {
  constructor({ person = "", phone = PhoneNumber.NONE, email = "" } = {}) { this.person = person; this.phone = phone; this.email = email; Object.freeze(this); }
  /** SF の LastName に使う名前（空なら「ご担当者」。mcmql.personName と同じ決まり） */
  get sfName() { return this.person || "ご担当者"; }
}
export class Company {
  constructor(name) { this.name = name; Object.freeze(this); }
  static of(v) { return new Company(CompanyName.of(v)); }
  get raw() { return this.name.raw; }
}

export class Lead {
  /**
   * @param {{company:Company, contact:Contact, srcKind:string, srcKey:string, sfLink?:SfLink, source?:LeadSource, stage?:McStage, temperature?:Temperature, owner?:OwnerName, data?:object, ctxData?:object, crossFrom?:string, crossId?:number}} p
   */
  constructor(p) {
    this.company = p.company; this.contact = p.contact; this.srcKind = p.srcKind; this.srcKey = p.srcKey;
    this.sfLink = p.sfLink || SfLink.NONE; this.source = p.source || LeadSource.BLANK; this.stage = p.stage || McStage.UNKNOWN;
    this.temperature = p.temperature || Temperature.UNKNOWN; this.owner = p.owner || OwnerName.NONE;
    this.rawPhone = p.rawPhone ?? p.contact.phone.digits;   // 取り込んだままの電話の文字（addLeadUnique・禁止の確かめにはこちらを渡す）
    this.colsData = p.colsData;   // cols.data に入れる値（CSV・SF だけ。無ければ入れない）
    this.sfLeadIdRaw = p.sfLeadIdRaw;   // 形の確かめなしでそのまま渡す SF リード ID（BALES・SF の今の呼び出しが、そのまま渡していたため）
    this.extra = p.extra || {};   // hot・next_at・attempts・assigned_to など、取り込み元ごとに足す列
    this.data = p.data; this.ctxData = p.ctxData || p.data || {}; this.crossFrom = p.crossFrom; this.crossId = p.crossId;
    Object.freeze(this);
  }

  /** BALES の行（camelCase・snake_case のどちらでも）から。mccall.js の fromBales と同じ取り出し方 */
  static fromBales(d = {}, { srcKey = "" } = {}) {
    const g = (...ks) => { for (const k of ks) { const v = d[k]; if (v != null && String(v).trim()) return String(v).trim(); } return ""; };
    return new Lead({ company: Company.of(g("companyName", "company_name")), contact: new Contact({ person: g("targetName", "target_name"), phone: PhoneNumber.parse(g("companyTel1", "company_tel1", "personalTel", "personal_tel")) }), srcKind: "bales", srcKey, data: d, rawPhone: g("companyTel1", "company_tel1", "personalTel", "personal_tel") });
  }
  /** CSV の1行 {company, phone, person, sfLeadId, extra} から。長さ・タグの落とし方は取り込みの今の決まりのまま */
  static fromCsv(r = {}) {
    const company = clip(r.company, 200), phone = clip(r.phone, 40), person = clip(r.person, 100);
    const extra = {}; if (r.extra && typeof r.extra === "object") for (const [k, v] of Object.entries(r.extra).slice(0, 60)) { const kk = clip(k, 60), vv = clip(v, 1000); if (kk && vv) extra[kk] = vv; }
    const raw = digitsOnly(phone), ck = CompanyName.of(company).key;
    return new Lead({ company: Company.of(company), contact: new Contact({ person, phone: PhoneNumber.parse(phone) }), srcKind: "csv",
      srcKey: raw.length >= 9 ? raw : `co:${ck}`, sfLink: SfLink.of(r.sfLeadId), colsData: extra, data: extra, rawPhone: phone });
  }
  /** DOC（kincall 側の call_targets の1行）から。cross：部署をまたぐ記録 */
  static fromDoc(t = {}, { moveId } = {}) {
    return new Lead({ company: Company.of(t.company), contact: new Contact({ person: t.person || "", phone: PhoneNumber.parse(t.phone), email: t.email || "" }), srcKind: "doc", srcKey: String(t.id), rawPhone: t.phone,
      sfLink: SfLink.of(t.lead_id), ctxData: { email: t.email }, crossFrom: "DOC", crossId: moveId });
  }
  /**
   * リスト管理（mochica_bales_rows）の1行 {row_key, data, hot, lid} から。
   * @param {{listKey:string, carry:{next_at?:any, attempts?:any}, nextWhy?:any, assignedTo?:string}} o carry は mcseg.balesCarry の結果
   */
  static fromBalesRow(r = {}, { listKey = "", carry = {}, nextWhy = null, assignedTo } = {}) {
    const b = Lead.fromBales(r.data || {});
    const extra = { hot: r.hot };
    if (assignedTo !== undefined) extra.assigned_to = assignedTo;
    Object.assign(extra, { next_at: carry.next_at, next_why: nextWhy, attempts: carry.attempts });
    return new Lead({ company: b.company, contact: b.contact, srcKind: "bales", srcKey: `${listKey}|${r.row_key}`, rawPhone: b.rawPhone, sfLink: SfLink.of(r.lid), sfLeadIdRaw: r.lid, extra, ctxData: r.data });
  }
  /**
   * BALES のリードを、取り出し済みの会社名・電話・担当者から作る（追いかけ・引き継ぎ・大量割り振りなど、行の形が人ごとに違う入口用）。
   * @param {{company:string, phone:string, person?:string, srcKey:string, lid?:any, strictLid?:boolean, extra?:object, ctxData?:object}} o
   *   strictLid：SF のリード ID の形が正しいときだけ入れる（今の大量割り振りの決まり）。偽なら lid をそのまま渡す
   */
  static fromBalesParts({ company, phone, person = "", srcKey, lid, strictLid = false, extra = {}, ctxData }) {
    const raw = strictLid ? (SfLink.of(lid).leadId || null) : (lid || null);
    return new Lead({ company: Company.of(company), contact: new Contact({ person, phone: PhoneNumber.parse(phone) }), srcKind: "bales", srcKey, rawPhone: phone, sfLink: SfLink.of(lid), sfLeadIdRaw: raw, extra, ctxData });
  }
  /** SF のリード（sfLeadRow の結果 r と、元の Lead レコード rec）から。取り込み用 */
  static fromSfRow(r = {}, rec = {}) {
    return new Lead({ company: Company.of(r.company), contact: new Contact({ person: r.person || "", phone: PhoneNumber.parse(r.phone) }), srcKind: "sf", srcKey: String(rec.Id).slice(0, 18), rawPhone: r.phone,
      sfLink: SfLink.of(r.sf_lead_id), sfLeadIdRaw: r.sf_lead_id, extra: { hot: r.hot }, colsData: r.data, ctxData: r.data });
  }
  /** SF のリード（Lead レコード）から */
  static fromSf(rec = {}) {
    return new Lead({ company: Company.of(rec.Company), contact: new Contact({ person: rec.LastName || "", phone: PhoneNumber.parse(rec.Phone || rec.MobilePhone), email: rec.Email || "" }), srcKind: "sf", srcKey: String(rec.Id || ""),
      sfLink: SfLink.of(rec.Id), source: LeadSource.of(rec.LeadSource), stage: McStage.parse(rec.Status) });
  }

  /** 取り込めない行か：会社名が無く、電話も 9 桁未満（今の CSV の「bad」と同じ） */
  get isBad() { return !this.company.raw && digitsOnly(this.rawPhone).length < 9; }
  /** アプローチ禁止の確かめに渡す形 */
  get banArgs() { return { company: this.company.raw, phone: this.rawPhone, leadId: this.sfLeadIdRaw !== undefined ? this.sfLeadIdRaw : (this.sfLink.leadId || null) }; }

  /** addLeadUnique に渡す cols（今の呼び出しと同じキー） */
  toCols(listId) {
    const c = { list_id: listId, src: this.srcKind, src_key: this.srcKey, company: this.company.raw, phone: this.rawPhone, person: this.contact.person, sf_lead_id: this.sfLeadIdRaw !== undefined ? (this.sfLeadIdRaw || null) : (this.sfLink.leadId || null) };
    if (this.colsData !== undefined) c.data = this.colsData;
    Object.assign(c, this.extra);
    if (this.crossFrom) { c.cross_from = this.crossFrom; c.cross_id = this.crossId; }
    return c;
  }
  /** SF にリードを作る項目（mcmql.leadFields と同じ） */
  toSfLead(recordTypeId, extra = {}) {
    return leadFields({ company: this.company.raw, person: this.contact.person, phone: this.contact.phone.digits, email: this.contact.email, ...extra }, recordTypeId);
  }
  /** 画面・API に返す形（キー名はここだけで決める） */
  toApi() {
    return { company: this.company.raw, person: this.contact.person, phone: this.rawPhone, email: this.contact.email, source: this.source.label, stage: this.stage.code, hot: this.temperature.label, owner: this.owner.name, sf_lead_id: this.sfLink.leadId || null };
  }
}
