# MOCHICALL AI Router

`server/mcai_router.js` は社内データをローカルまたは社内ネットワーク上の Ollama だけに渡します。Ollama が失敗しても外部プロバイダーへ切り替えません。

## Ollama の設定

kinbot サーバーに次の環境変数を設定します。

```text
MCCALL_OLLAMA_URL=http://ollama.railway.internal:11434
MCCALL_OLLAMA_MODEL=<installed model name>
```

URL は localhost または社内ネットワークを指す必要があります。2つの値がそろわない場合、ルーターを使う機能はデータを送らずに停止します。通話文字起こしからの候補抽出は `MCCALL_FILL_AI=1` で明示的に有効にした場合だけ動き、1日の上限は `MCCALL_FILL_AI_DAILY`（既定30件）です。

## 合成テストデータでの外部接続

外部プロバイダーは、呼び出し側が `synthetic_test` と明示し、さらに `MCCALL_AI_EXTERNAL_TESTS=1` を設定した場合だけ候補になります。Groq は `MCCALL_GROQ_FREE=1`・API キー・`MCCALL_GROQ_MODEL`、OpenRouter は API キーと `:free` で終わるモデル名が必要です。これらを設定しても `internal` のリクエストは外部へ送られません。合成テストには顧客・社員のデータを入れないでください。

外部テスト用の入口は HTTP API に公開していません。`node dev/mcai_router_test.mjs` は通信を差し替えて確認するため、外部プロバイダーへ接続しません。

## 今回の移行範囲

第一段では、日程打診の分類（`mcsched.js`）と、任意で動かす通話文字起こしの候補抽出（`mcfill.js`）を Ollama 経由にしました。段階移行のため、それ以外の既存 AI 経路は今回変更していません。MOCHICALL の全 AI 機能がまだローカル限定になったわけではありません。
