// 利用ATSの推定の試験（kinbot-for-mochica src/core/ats/sf-picklist.test.ts を JS にしたもの）
// Salesforce の「利用中ATS」(ATS__c) に入れる値（sf-picklist.ts）のテスト。ASUMO には無い（新規）。
//
// 凍結すること:
//   - 出す値は選択リストの語彙（SF_ATS_PICKLIST）だけ。ATS名を出すのは新卒証拠ゲートが「確定」のときだけ
//   - ATSの候補（要確認・中途用）が1つでもある会社には「無し」「母集団形成の媒体で管理」を書かない
//     （ASUMO observe.ts の規律。ATSの証拠がある会社を未導入と出すと架電が空振りする）
//   - 要確認・不明・取得失敗・壊れた入力は「書かない」（null）＋理由。例外は投げない

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  SF_ATS_BY_VENDOR_ID,
  SF_ATS_MEDIA,
  SF_ATS_NONE,
  SF_ATS_OTHER,
  SF_ATS_PICKLIST,
  toSfAtsValue } from "../server/mcats_sfpick.js";
import { GRADE, SCOPE } from "../server/mcats_scope.js";
import { registry, KIND_LABEL } from "../server/mcats_vendor.js";
import { summarizeAts } from "../server/mcats_detect.js";
import { observeAts } from "../server/mcats_observe.js";


const NOW = new Date("2026-11-19T00:00:00+09:00");

function hitOf(v, url = "https://example-tenant.test/27/entry") {
  return {
    id: v.id, name: v.name, vendor: v.vendor, kind: v.kind, kindLabel: KIND_LABEL[v.kind], own: !!v.own,
    note: "", confidence: 0.9, evidence: "テスト", source: "link", url, context: "",
  };
}
const vendor = (id) => registry().find((v) => v.id === id);

/** 判定結果の最小形（scan.ts の pack と同じ形。confirmed は確定のときだけ埋める）。 */
function scanResult(grade, opts = {}) {
  const confirmed = grade === GRADE.CONFIRMED ? opts.det ?? null : null;
  return {
    grade,
    reason: "テストの理由",
    scope: grade === GRADE.CONFIRMED ? SCOPE.SHINSOTSU : SCOPE.UNKNOWN,
    years: grade === GRADE.CONFIRMED ? ["27"] : [],
    confirmed,
    confidence: confirmed ? 1 : 0,
    atsUrl: confirmed?.url ?? opts.candidates?.[0]?.url ?? "",
    chutoAts: opts.chutoAts ?? "",
    reviewAts: opts.reviewAts ?? "",
    graded: (opts.candidates ?? (confirmed ? [confirmed] : [])).map((d) => ({
      ref: { det: d, atsUrl: d.url, context: "", fromUrl: "" },
      g: { grade, reason: "テスト", scope: SCOPE.UNKNOWN, confidence: 0.5, years: [] },
    })),
    others: [],
    memo: "",
    trail: opts.trail ?? "トップ→採用ページ",
    fetches: 2,
  };
}

function entryOf(verdict, type) {
  return { ATS判定: verdict, entry_type: type, entry_host: "", ベンダー: "", 確度: 70, 重症度: 3, 動線内訳: "", 証跡数: 1, 根拠: "テストの根拠" };
}

const ENTRY_TYPES = ["google_form", "mail_direct", "phone_only", "pdf_download", "media_only", "ats_vendor", "generic_form", "own_form", "none"];
const VERDICTS = ["導入済", "未導入", "要確認", "不明"];
const GRADES = Object.values(GRADE);

describe("[1] 確定したATSだけを選択肢の名前で書く", () => {
  test("指定の11社は対応する選択肢に写す", () => {
    const want = {
      kanrikun: "採用一括かんりくん", aol: "AOL", hrmos: "HRMOS", iweb: "i-web", sonar: "sonarATS", jobcan: "ジョブカン",
      herp: "HERP", mochica: "MOCHICA", e2r: "e2Rプロ", "caritas-contact": "キャリタスContact", "line-saiyo-connect": "LINE採用コネクト",
    };
    assert.deepEqual({ ...SF_ATS_BY_VENDOR_ID }, want);
    for (const [id, value] of Object.entries(want)) {
      const d = toSfAtsValue({ ats: scanResult(GRADE.CONFIRMED, { det: hitOf(vendor(id)) }) });
      assert.equal(d.value, value, id);
      assert.equal(d.evidenceUrl, "https://example-tenant.test/27/entry");
      assert.match(d.reason, /27卒/);
    }
  });

  test("対応の無い kind=ats（JobSuite・Airワーク・外資など）は「その他」。理由にATS名を残す", () => {
    const others = registry().filter((v) => v.kind === "ats" && !(v.id in SF_ATS_BY_VENDOR_ID));
    assert.ok(others.length >= 5);
    for (const v of others) {
      const d = toSfAtsValue({ ats: scanResult(GRADE.CONFIRMED, { det: hitOf(v) }) });
      assert.equal(d.value, SF_ATS_OTHER, v.id);
      assert.ok(d.reason.includes(v.name), d.reason);
    }
  });

  test("REGISTRY に登録された id で、対応表に載せた id はすべて実在する（綴り違いで黙って「その他」に落ちない）", () => {
    const ids = new Set(registry().filter((v) => v.kind === "ats").map((v) => v.id));
    for (const id of Object.keys(SF_ATS_BY_VENDOR_ID)) assert.ok(ids.has(id), id);
  });

  test("確定でも ATS でない参照（媒体・フォーム）は書かない（防御）", () => {
    const d = toSfAtsValue({ ats: scanResult(GRADE.CONFIRMED, { det: hitOf(vendor("mynavi")) }) });
    assert.equal(d.value, null);
  });

  test("確定のときは動線が未導入でも ATS 名を優先する", () => {
    const d = toSfAtsValue({ ats: scanResult(GRADE.CONFIRMED, { det: hitOf(vendor("sonar")) }), entry: entryOf("未導入", "mail_direct") });
    assert.equal(d.value, "sonarATS");
  });
});

describe("[2] ATSの候補がある会社は「無し」「媒体で管理」にしない", () => {
  for (const grade of [GRADE.REVIEW, GRADE.CHUTO, GRADE.NO_SHINSOTSU, GRADE.NONE]) {
    test(`${grade}・候補ありで動線が未導入 → 書かない`, () => {
      const cand = hitOf(vendor("hrmos"), "https://hrmos.co/pages/acme/jobs");
      for (const type of ["mail_direct", "media_only", "google_form"]) {
        const d = toSfAtsValue({ ats: scanResult(grade, { candidates: [cand] }), entry: entryOf("未導入", type), entryPageUrl: "https://acme.example/recruit/" });
        assert.equal(d.value, null, `${grade}/${type}: ${d.reason}`);
        assert.match(d.reason, /HRMOS/);
      }
    });
  }
  test("graded が空でも中途ATS名・要確認ATS名が残っていれば書かない", () => {
    assert.equal(toSfAtsValue({ ats: scanResult(GRADE.CHUTO, { chutoAts: "HRMOS採用（ハーモス）" }), entry: entryOf("未導入", "mail_direct") }).value, null);
    assert.equal(toSfAtsValue({ ats: scanResult(GRADE.REVIEW, { reviewAts: "sonar ATS" }), entry: entryOf("未導入", "mail_direct") }).value, null);
  });
});

describe("[3] 動線が未導入と言い切れたときだけ「無し」「母集団形成の媒体で管理」", () => {
  test("媒体のみ → 母集団形成の媒体で管理", () => {
    const d = toSfAtsValue({ ats: scanResult(GRADE.NONE), entry: entryOf("未導入", "media_only"), entryPageUrl: "https://acme.example/recruit/" });
    assert.equal(d.value, SF_ATS_MEDIA);
    assert.equal(d.evidenceUrl, "https://acme.example/recruit/");
  });
  test("手作業の動線（4型）→ 無し", () => {
    for (const t of ["google_form", "mail_direct", "phone_only", "pdf_download"]) {
      assert.equal(toSfAtsValue({ ats: scanResult(GRADE.NONE), entry: entryOf("未導入", t) }).value, SF_ATS_NONE, t);
    }
  });
  test("自社フォーム・汎用フォームは「無し」と書かない（2026-11-19 実測: かんりくん導入企業を own_form で「無し」と誤判定）", () => {
    for (const t of ["own_form", "generic_form"]) {
      assert.equal(toSfAtsValue({ ats: scanResult(GRADE.NONE), entry: entryOf("未導入", t) }).value, null, t);
    }
  });
  test("新卒採用なし（ATSの参照ゼロ）でも、動線が未導入なら書く", () => {
    assert.equal(toSfAtsValue({ ats: scanResult(GRADE.NO_SHINSOTSU), entry: entryOf("未導入", "mail_direct") }).value, SF_ATS_NONE);
  });
  test("動線が 導入済・要確認・不明 なら書かない", () => {
    for (const v of ["導入済", "要確認", "不明"]) {
      const d = toSfAtsValue({ ats: scanResult(GRADE.NONE), entry: entryOf(v, v === "不明" ? "none" : "ats_vendor") });
      assert.equal(d.value, null, v);
    }
  });
  test("動線を渡さなければ ATS の確定だけを見る（未確定は書かない）", () => {
    assert.equal(toSfAtsValue({ ats: scanResult(GRADE.NONE) }).value, null);
  });
  test("実際のページから: 媒体リンクしか無い採用ページ → 母集団形成の媒体で管理", () => {
    const html = `<html><body><div><h2>採用情報</h2>
      <a href="https://job.mynavi.jp/28/pc/search/corp123/outline.html">マイナビ2028のエントリーページへ</a></div></body></html>`;
    const obs = observeAts({ pages: [{ url: "https://acme.example.co.jp/recruit/", html, role: "recruit" }], now: NOW });
    const d = toSfAtsValue(obs);
    assert.equal(d.value, SF_ATS_MEDIA, d.reason);
    assert.equal(d.evidenceUrl, "https://acme.example.co.jp/recruit/");
  });
  test("実際のページから: 取れたが動線ゼロ → 書かない", () => {
    const obs = observeAts({ pages: [{ url: "https://acme.example.co.jp/recruit/", html: "<html><body><p>当社は部品を製造しています。</p></body></html>", role: "recruit" }], now: NOW });
    assert.equal(toSfAtsValue(obs).value, null);
  });
});

describe("[4] 取得失敗・壊れた入力は書かない（例外を投げない）", () => {
  test("起点の取得に失敗した会社", () => {
    const d = toSfAtsValue({ ats: scanResult(GRADE.NONE, { trail: "起点取得失敗（timeout）" }), entry: summarizeAts([], { pagesOk: 0 }) });
    assert.equal(d.value, null);
    assert.ok(d.reason.length > 0);
  });
  test("null・空・型違い", () => {
    const bad = [null, undefined, {}, { ats: null }, { ats: { grade: 5 } }, { ats: "確定" }];
    for (const b of bad) {
      const d = toSfAtsValue(b);
      assert.equal(d.value, null, JSON.stringify(b));
      assert.equal(d.evidenceUrl, null);
      assert.match(d.reason, /書かない/);
    }
  });
  test("graded や years が壊れていても落ちない", () => {
    const ats = { ...scanResult(GRADE.NONE), graded: null, years: null };
    assert.equal(toSfAtsValue({ ats, entry: entryOf("未導入", "mail_direct") }).value, SF_ATS_NONE);
  });
});

describe("[5] 選択リストの語彙の外の値は出さない（全組み合わせ）", () => {
  test("ベンダー × 判定グレード × 動線の判定 × 動線の型のどれでも、値は選択肢か null", () => {
    const allowed = new Set(SF_ATS_PICKLIST);
    assert.equal(allowed.size, 14, "11社＋その他＋媒体で管理＋無し");
    let n = 0;
    for (const v of registry()) {
      for (const grade of GRADES) {
        for (const withCand of [false, true]) {
          for (const verdict of VERDICTS) {
            for (const type of ENTRY_TYPES) {
              const det = hitOf(v);
              const ats = scanResult(grade, { det, candidates: withCand ? [det] : [] });
              const d = toSfAtsValue({ ats, entry: entryOf(verdict, type) });
              n++;
              if (d.value === null) continue;
              assert.ok(allowed.has(d.value), `${v.id}/${grade}/${verdict}/${type} → ${d.value}`);
              // ATS名（無し・媒体以外）は確定のときだけ
              if (d.value !== SF_ATS_NONE && d.value !== SF_ATS_MEDIA) assert.equal(grade, GRADE.CONFIRMED, `${v.id}/${grade} → ${d.value}`);
              // 未導入側の値は、確定でなく・候補なし・動線が未導入のときだけ
              else {
                assert.notEqual(grade, GRADE.CONFIRMED);
                assert.equal(withCand, false);
                assert.equal(verdict, "未導入");
              }
            }
          }
        }
      }
    }
    assert.ok(n > 1000);
  });
});
