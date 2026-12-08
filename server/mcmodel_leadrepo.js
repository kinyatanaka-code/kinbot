// リードの出し入れ（リポジトリ）。なぜ：リードを DB に入れる呼び出しが mccall.js の 13 か所で、それぞれ cols を手で組んでいたため。
// Lead（mcmodel_lead.js）を渡せば、重複・アプローチ禁止の確かめつきの addLeadUnique に今と同じ形で渡す。
// addLeadUnique は mccall.js にあり（そこから読み込むと輪になる）、呼ぶ側から渡してもらう。
export class LeadRepository {
  /** @param {(cols: object, ctx: object) => Promise<{added?:boolean, id?:number, dup?:object, banned?:boolean, bad?:boolean, nokey?:boolean}>} addLeadUnique */
  constructor(addLeadUnique) { if (typeof addLeadUnique !== "function") throw new Error("addLeadUnique が必要です"); this._add = addLeadUnique; Object.freeze(this); }
  /** 1件入れる（重複・禁止ならそう返す）。戻り値は addLeadUnique と同じ */
  insertUnique(lead, listId) { return this._add(lead.toCols(listId), { data: lead.ctxData }); }
}
