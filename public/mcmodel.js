// 画面でも使う「温度」の決まりを1か所にまとめたもの（サーバの server/mcmodel_temperature.js と同じ決まり）。
// なぜ：ホット（3以上）／ウォーム（2）／コールド（それ以外）の変換が、リスト管理（mcbales.js）と架電画面（mccall.js）に別々に書かれていたため。
(function () {
  var LABEL = { hot: "ホット", warm: "ウォーム", cold: "コールド" };
  // n：ホット度（条件を満たした数）。空・読めない値はコールド（サーバの COALESCE(hot,0) と同じ）
  function hot(n) {
    var v = Number(n) || 0;
    var cls = v >= 3 ? "hot" : v === 2 ? "warm" : "cold";
    return { cls: cls, label: LABEL[cls] };
  }
  window.MCM = { hot: hot };
})();
