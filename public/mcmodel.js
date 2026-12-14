// 画面でも使う「温度」「会社名」「言葉」を比べる決まりを1か所にまとめたもの（温度はサーバの server/mcmodel_temperature.js と同じ決まり）。
// なぜ：同じ変換が、リスト管理（mcbales.js）と架電画面（mccall.js）に別々に書かれていたため。
(function () {
  var LABEL = { hot: "ホット", warm: "ウォーム", cold: "コールド" };
  // n：ホット度（条件を満たした数）。空・読めない値はコールド（サーバの COALESCE(hot,0) と同じ）
  function hot(n) {
    var v = Number(n) || 0;
    var cls = v >= 3 ? "hot" : v === 2 ? "warm" : "cold";
    return { cls: cls, label: LABEL[cls] };
  }
  // 会社名を比べる形（商談の会社名と架電先の会社名を結ぶ。リスト管理の画面で使う）：全角半角・法人格・空白の違いをならす
  function coKey(s) {
    return String(s || "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|一般社団法人|一般財団法人|社会福祉法人|医療法人|学校法人|\(株\)|㈱|（株）|\s/g, "").toLowerCase();
  }
  // ヒアリングの言葉（所在地・業種など）を比べる形：全角半角・記号・敬称の違いをならす（架電画面の「前の答えと同じか」の判定）
  function textKey(v) {
    return String(v == null ? "" : v).normalize("NFKC").toLowerCase().replace(/株式会社|有限会社|合同会社|\(株\)|\(有\)/g, "")
      .replace(/[\s,、.。・\/:\-\(\)「」『』]/g, "").replace(/(様|さん|殿|御中)$/, "");
  }
  window.MCM = { hot: hot, coKey: coKey, textKey: textKey };
})();
