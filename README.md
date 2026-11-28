# mdsig_kds

[md-signature](https://github.com/SHIOZAKI-Shota/md-signature) の鍵ディレクトリのサーバ（key directory server、`https://keys.mdsig.dev/v1/*`）です。`method: directory` の署名者（メールアドレス）について、メールで持ち主を確認したうえで公開鍵を公開します（SPEC 4.7 節）。Cloudflare Workers、Hono、D1、Email Service で動作します。画面（参照・登録・削除・確認・署名ページ）は mdsig_dot_dev リポジトリが `keys.mdsig.dev` の `/v1/*` 以外で配信します。

The key directory server for md-signature (`https://keys.mdsig.dev/v1/*`). It publishes a public key for an email address after the owner confirms it by email (SPEC Section 4.7). It runs on Cloudflare Workers with Hono, D1, and Email Service. The pages (lookup, registration, removal, confirmation, signing page) are served by the mdsig_dot_dev repository on every `keys.mdsig.dev` path other than `/v1/*`.

## API

| | |
| --- | --- |
| `GET /v1/keys/<sha256(email) hex>` | 確認済みの鍵（SPEC 4.7 の形式）。なければ 404 / Confirmed keys in the SPEC 4.7 shape, or 404 |
| `POST /v1/challenges` | `{"challenge"}`。10 分で失効、1 回限り / expires in 10 minutes, single use |
| `POST /v1/registrations` | `@mdsig/core` の `RegistrationRequest`。確認メールを送信 / sends a confirmation email |
| `POST /v1/removals` | `{"email","key"?}`。鍵があれば確認メールを送信。`challenge` と `proof`（`createRemoval`）を付けると、署名した鍵を直ちに削除 / sends a confirmation email when the address has keys; with `challenge` and `proof` (`createRemoval`), removes the signing key at once |
| `POST /v1/confirm/preview`, `POST /v1/confirm` | `{"token"}`。メールのリンクの内容を表示、確定 / shows and confirms the request from the email link |

すべての応答に `Access-Control-Allow-Origin: *` を付けます（Cookie は使いません）。クライアントは `@mdsig/core` の `registerWithDirectory`・`requestDirectoryRemoval`・`removeWithKey` と、`mdsig directory register|remove` です。確認メールのリンクは `<BASE_URL>/confirm#<token>` です。

Every response carries `Access-Control-Allow-Origin: *` (no cookies are used). Clients are `registerWithDirectory`, `requestDirectoryRemoval`, and `removeWithKey` in `@mdsig/core`, and `mdsig directory register|remove`. Confirmation links are `<BASE_URL>/confirm#<token>`.

## 開発 / Development

```sh
pnpm install
cp .dev.vars.example .dev.vars          # 確認リンクを手元の画面に向ける / point confirmation links at the local pages
npx wrangler d1 migrations apply mdsig-kds --local
pnpm dev                              # http://localhost:8787/v1/...
pnpm test && pnpm typecheck
```

開発中の確認メールは送信されず、`wrangler dev` のログに出力先のファイルが表示されます。 / In development, confirmation emails are not sent; the `wrangler dev` log shows the files they were written to.

## デプロイ / Deployment

```sh
npx wrangler d1 create mdsig-kds   # 表示された database_id を wrangler.jsonc に追加 / add the printed database_id to wrangler.jsonc
npx wrangler d1 migrations apply mdsig-kds --remote
npx wrangler email sending enable keys.mdsig.dev
pnpm run deploy                           # ルート keys.mdsig.dev/v1/*（ゾーン mdsig.dev）/ route keys.mdsig.dev/v1/* in the mdsig.dev zone
```

`keys.mdsig.dev` の DNS レコード（プロキシ有効）は、mdsig_dot_dev の Worker のカスタムドメイン、または手動で用意します。 / The proxied DNS record for `keys.mdsig.dev` comes from the mdsig_dot_dev Worker's setup or is added by hand.
