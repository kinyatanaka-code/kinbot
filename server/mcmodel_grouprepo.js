// グループ（切り口・保存した絞り込み）の出し入れ。なぜ：「読むだけ」に見える groupMembers・cutsBalesKeys が、中で mc_import_link に
// 書いていて（リスト管理の行を MOCHICALL のリードに結びつける）、どこで書き込みが起きるか分かりにくかったため。
// 読みの入口（find・members・balesKeys）と、書き込み（syncImportLink）を名前で分けた。実装は mccuts.js にあり、そこから渡してもらう（輪にならないように）。
export class GroupRepository {
  /**
   * @param {{find:(id:any)=>Promise<any>, members:(id:any)=>Promise<any>, balesKeys:(filters:any)=>Promise<any[]>, syncImportLink:(imp:any, o?:{fresh?:boolean})=>Promise<any>}} fns
   */
  constructor(fns) { this._f = fns; Object.freeze(this); }
  /** 保存したグループ1つ {id, name, filters}。無ければ null（書き込みなし） */
  find(id) { return this._f.find(id); }
  /** グループを担当ごとに分けた件数とアポ率。先に結びつけを更新する（書き込みあり：mc_import_link） */
  members(id) { return this._f.members(id); }
  /** 条件に合う会社を [list_key, row_key] で返す。先に結びつけを更新する（書き込みあり：mc_import_link） */
  balesKeys(filters) { return this._f.balesKeys(filters); }
  /** リスト管理の行を MOCHICALL のリードに結びつける（mc_import_link に書く唯一の入口。30分ためる。fresh で強制） */
  syncImportLink(imp, opts) { return this._f.syncImportLink(imp, opts); }
}
