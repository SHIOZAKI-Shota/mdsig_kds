# mdsig_kds

[md-signature](https://github.com/SHIOZAKI-Shota/md-signature) の鍵ディレクトリサーバです。`method: directory` の署名者（メールアドレス）について、メールで持ち主を確認したうえで公開鍵を公開します（SPEC 4.7 節）。Cloudflare Workers、Hono、D1、Email Service で動作します。誰でも同じ API で自分の鍵ディレクトリを運用でき、keys.mdsig.dev もその1つです。

The key directory server for md-signature. It publishes a public key for an email address after the owner confirms it by email (SPEC Section 4.7). It runs on Cloudflare Workers with Hono, D1, and Email Service. Anyone can run a directory with the same API; keys.mdsig.dev is one of them.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/SHIOZAKI-Shota/mdsig_kds)

## API

| | |
| --- | --- |
| `GET /v1/keys/<sha256(email) hex>` | 確認済みの鍵（SPEC 4.7 の形式）。なければ 404 / Confirmed keys in the SPEC 4.7 shape, or 404 |
| `POST /v1/challenges` | `{"challenge"}`。10 分で失効、1 回限り / expires in 10 minutes, single use |
| `POST /v1/registrations` | `@mdsig/core` の `RegistrationRequest`。確認メールを送信 / sends a confirmation email |
| `POST /v1/removals` | `{"email","key"?}`。鍵があれば確認メールを送信。`challenge` と `proof`（`createRemoval`）を付けると、署名した鍵を直ちに削除 / sends a confirmation email when the address has keys; with `challenge` and `proof` (`createRemoval`), removes the signing key at once |
| `POST /v1/confirm/preview`, `POST /v1/confirm` | `{"token"}`。メールのリンクの内容を表示、確定 / shows and confirms the request from the email link |

すべての応答に `Access-Control-Allow-Origin: *` を付けます（Cookie は使いません）。クライアントは `@mdsig/core` の `registerWithDirectory`・`requestDirectoryRemoval`・`removeWithKey` と、`mdsig directory register|remove --directory <URL>` です。

Every response carries `Access-Control-Allow-Origin: *` (no cookies are used). Clients are `registerWithDirectory`, `requestDirectoryRemoval`, and `removeWithKey` in `@mdsig/core`, and `mdsig directory register|remove --directory <URL>`.

## 同梱する画面 / Pages

- `/confirm#<token>`：確認メールのリンク先。申請の内容を表示し、ボタンで確定します。 / The target of the confirmation link: it shows the request and confirms it with a button.
- `/`：ディレクトリの説明と運用方針のひな形。公開前に「Abuse」と「Operator and contact」を書き換えてください。 / A description and a policy template. Replace "Abuse" and "Operator and contact" before you publish.

登録と削除の画面は同梱しません（CLI と `@mdsig/core` から行えます）。 / Registration and removal pages are not included; use the CLI or `@mdsig/core`.

## 自分のディレクトリを立てる / Running your own directory

1. `wrangler.jsonc` を書き換えます。 / Edit `wrangler.jsonc`:
   - `vars.BASE_URL`：ディレクトリの https のオリジン（確認リンクの先） / the directory's https origin (confirmation links point here)
   - `vars.MAIL_FROM` と `send_email[0].allowed_sender_addresses`：Email Service に登録したドメインの送信元 / a sender on a domain onboarded to Email Service
   - `routes`：カスタムドメイン（例 `{ "pattern": "keys.example.org", "custom_domain": true }`） / a custom domain
2. デプロイします。 / Deploy:

```sh
pnpm install
pnpm wrangler d1 create mdsig-kds                     # 表示された database_id を wrangler.jsonc に追加 / add the printed database_id to wrangler.jsonc
pnpm wrangler email sending enable keys.example.org
pnpm run deploy                                       # マイグレーションを適用してからデプロイ / applies migrations, then deploys
```

3. 検証者がこのディレクトリを使うには、メールのドメインの `_mdsig` TXT レコードに `dir=` で指定するか、検証者が信頼する一覧に加えます（`mdsig directory trust add`）。md-signature の実装が既定で信頼する一覧に加える基準は [KEY_DIRECTORIES.md](https://github.com/SHIOZAKI-Shota/md-signature/blob/main/KEY_DIRECTORIES.md) にあります。 / Verifiers use the directory when the email domain names it with `dir=` in its `_mdsig` TXT record, or when they trust it (`mdsig directory trust add`). The criteria for the default list of the md-signature implementations are in KEY_DIRECTORIES.md.

## 別の Worker に組み込む / Embedding in another Worker

このリポジトリは、Hono アプリとしても取り込めます（mdsig.dev のサイトはこの形で使用しています）。 / The repository can also be imported as a Hono app; the mdsig.dev website uses it this way.

```jsonc
// package.json
"dependencies": { "mdsig_kds": "github:SHIOZAKI-Shota/mdsig_kds#v0.1.0" }
```

```ts
import { app, cleanup, type KdsEnv } from "mdsig_kds";
// fetch: app.fetch(request, env, ctx)  scheduled: cleanup(env.DB, Date.now())
```

取り込む側の Worker には、`KdsEnv` と同じ名前のバインディング（`DB`、`EMAIL`、`RATE_LIMIT`、`BASE_URL`、`MAIL_FROM`）と、マイグレーション（`node_modules/mdsig_kds/migrations`）が必要です。配布物は TypeScript のソースなので、取り込む側でトランスパイルしてください。

The embedding Worker needs bindings with the names in `KdsEnv` (`DB`, `EMAIL`, `RATE_LIMIT`, `BASE_URL`, `MAIL_FROM`) and the migrations in `node_modules/mdsig_kds/migrations`. The package is TypeScript source; the embedding build has to transpile it.

## 開発 / Development

```sh
pnpm install
cp .dev.vars.example .dev.vars
pnpm wrangler d1 migrations apply mdsig-kds --local
pnpm dev                              # http://localhost:8787
pnpm test && pnpm typecheck
```

開発中の確認メールは送信されず、`wrangler dev` のログに出力先のファイルが表示されます。 / In development, confirmation emails are not sent; the `wrangler dev` log shows the files they were written to.

## ライセンス / License

MIT（[LICENSE](LICENSE)）
