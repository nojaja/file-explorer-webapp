# ファイルエクスプローラ Webアプリ

## 概要
特定のフォルダ配下のファイル・フォルダをWeb UIで操作できるNode.jsアプリ（Docker対応）

## 主な機能
- ファイル・フォルダ一覧表示
- ファイル/フォルダのダウンロード・削除
- フォルダのzipダウンロード（stream対応）
- OAUTH認証（github/gitlab）
- 日本語UI

## セットアップ

開発には Node.js 24.15 以降の 24 系、または Node.js 26 以降を使用します。

```sh
npm ci --ignore-scripts
```

## 開発とテスト

- `npm run build` で Vite がブラウザー用の `dist/frontend.bundle.js` と Node.js 用の `build/bundle.cjs` を生成します。ローカル起動はビルド後に `npm run start:local` を実行します。
- `npm test` で Vitest の単体テスト、`npm run qa` でカバレッジを含む品質チェックを実行します。稼働中のアプリと OAuth を使う API 統合テストは `npm run test:integration` です。
- ブラウザー E2E は `npx playwright install` の後に `npm run test:e2e` を実行します。Vitest が Playwright 経由で Chromium、Firefox、WebKit を起動します。`npm run test:e2e -- --project chromium` でブラウザーを指定できます。E2E と API 統合テストで既存サーバーを使う場合は `E2E_BASE_URL` と `WEB_ROOT_PATH` を設定します。

## 環境変数
- .env.example を参照

## Docker
```sh
docker build -t file-explorer-webapp .
docker run --env-file .env -p 3000:3000 file-explorer-webapp
```

## Dockerでの再ビルド・再起動手順

### モジュールや依存パッケージ、コードの更新を確実に反映するには：

```sh
docker-compose up -d --force-recreate --build app
```
- これにより、appサービスのイメージを再ビルドし、コンテナを強制再作成します。
- `docker-compose restart app` ではコードや依存パッケージの変更が反映されない場合があります。
- 依存パッケージやDockerfile、ソースコードを更新した場合は必ず上記コマンドを使ってください。

### npm start のポート自動選択

`npm start` は GitLab 用の公開ポートを自動選択します。既定の `8929` や `2222` が使用中でも、空いている次のポートへ切り替えて起動します。

- GitLab HTTP: `8929` から順に探索
- GitLab SSH: `2222` から順に探索
- 明示指定したい場合は `GITLAB_HOST_PORT` / `GITLAB_SSH_HOST_PORT` を環境変数で設定

### Hydra のコールバック設定

Docker Compose で利用する `.env` は `WEB_ROOT_PATH=/console/` に設定します。既存の `conf/authorization-provider-config.json` では、`HYDRA_CALLBACK_URL` を `http://localhost:3000/console/auth/hydra/callback` に設定します。`a.localhost` 用の設定には `http://a.localhost:3000/console/auth/hydra/callback` を指定します。

設定変更を既存の Docker Compose 環境に反映するには、Hydra と初期化サービスも再作成します。

```sh
docker compose up -d --build --force-recreate hydra hydra-init app
```

## テスト

```sh
npm test            # 単体テスト
npm run test:ci     # 単体テストとカバレッジ検査
npm run test:e2e    # E2E テスト
```

## 品質チェック

変更の完了時に `npm run qa` を実行します。全ログは `.cache/qa-last.log` に保存されます。GitHub Actions では `npm run qa:ci` が実行されます。

```sh
npm run qa -- --verbose  # 実行中のログを表示
npm run cpd              # 本体の重複を検出
npm run test:dedup       # テストの重複を検出
npm run docs             # docs/typedoc-md/ に API ドキュメントを生成
```

変更差分のミューテーションテストを実施する場合は `npm run test:mutation` を使用します。


## gitlab　設定手順
## gitlabの初期パスワード
/etc/gitlab/initial_root_password の中に初期パスワードがあります。

## Add new application
1. open Add new application page
http://gitlab.localhost:8929/admin/applications/new

`8929` が使用中で `npm start` が別ポートを選んだ場合は、そのポート番号で読み替えてください。

- Name:file-explorer-webapp
- Redirect URI:
 - http://localhost:3000/console/auth/callback
 - http://a.localhost:3000/console/auth/callback
 - http://b.localhost:3000/console/auth/callback

- Scopes
 - read_user
 - openid
 - profile
 - email
 
2. Save application

既存の GitLab アプリケーションでは、登録済みの Redirect URI も上記の URL に更新します。

3. edit authorization-provider-config.json
- Application ID -> GITLAB_CLIENT_ID
- Secret -> GITLAB_CLIENT_SECRET
- Callback URL -> GITLAB_CALLBACK_URL

4. Continue

5. get my email & edit authorization-config.json
http://gitlab.localhost:8929/-/user_settings/profile

ここも `npm start` が別ポートを選んだ場合は、そのポート番号でアクセスしてください。
Main settings > Email -> authorization.rules.email

6. restart app
docker-compose up -d --force-recreate --build app
