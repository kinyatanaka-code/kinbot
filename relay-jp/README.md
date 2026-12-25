# relay-jp（空間エディタの国内中継）

アチコチバースの空間（〇〇.aticoti.com）は、海外からのログイン・管理の窓口を断る。
kinbot（Railway・海外）からの書き込みを、日本に置いたこの中継を通して届ける。

- 行き先は `https://〇〇.aticoti.com/` だけ。合言葉（`RELAY_KEY`）が合う呼び出しだけ受ける。
- 中身はそのまま渡すだけで、何も残さない。

## Google Cloud（Cloud Run 関数・東京）に置く

1. Google Cloud コンソール →「Cloud Run」→「関数を作成」（または「サービスを作成」→「関数」）
2. リージョン：`asia-northeast1（東京）`、認証：「未認証の呼び出しを許可」（合言葉で守る）
3. ランタイム：Node.js 20 以上、エントリポイント：`relay`
4. `index.js` と `package.json` を、このフォルダの中身に置き換える
5. 環境変数 `RELAY_KEY` に長い合言葉（英数字40文字くらい）を入れてデプロイ
6. できた URL と合言葉を、kinbot（Railway）の `SPACE_RELAY_URL` と `SPACE_RELAY_KEY` に入れる

## 確かめる

kinbot のエディタで管理者が `/api/space/check?site=https://〇〇.aticoti.com` を開く。
`relayCheck.status` が 200 なら、日本からとして入れている。403 なら、その置き場所は「海外」と見られている（VPS などに置き換える）。

## VPS に置くとき

`RELAY_KEY=... PORT=8080 node index.js`（Node.js 20 以上）。https で受けるように、前に nginx などを置く。
