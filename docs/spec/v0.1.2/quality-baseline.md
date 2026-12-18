# v0.1.2 品質ベースライン初回監査

## 受け入れ条件

- `npm run qa` が型チェック、Biome、ESLint、依存レイヤー、重複検出、単体テスト、依存監査、ビルド、API ドキュメント生成を通過する。
- `npm run test:ci` で文、分岐、関数、行のカバレッジがそれぞれ 50% 以上になる。ソースとテストの重複検出は各 0 件とする。
- クリーンインストールで非推奨の依存関係が報告されず、`npm audit` が脆弱性 0 件を返す。
- GitHub Actions が push と pull request で `npm run qa:ci` を実行する。ミューテーションテストは独立したコマンドで実行でき、スコアの閾値は 100% とする。

## 設計判断

- 既存の JavaScript を `allowJs` と `checkJs` で検査する。Express のセッションとブラウザの共有プロパティは型宣言で補う。型チェックと ESLint は `.cache/` に診断用キャッシュを保存する。
- Jest 30 をネイティブ ESM で実行し、Jest 用のミューテーション設定は通常設定を継承してタイムアウトだけを 120 秒に設定する。DOM を使うテストには、非推奨の依存関係を解消した jsdom を Jest のカスタム環境で提供する。[Jest のテスト環境](https://jestjs.io/docs/test-environment)
- TypeDoc の公開 API に TypeScript が解決したソースを渡して `docs/typedoc-md/` を生成する。これにより、依存更新で削除された minimatch の `matchOne` API を使わずに済む。[minimatch 11 の非互換情報](https://github.com/actions/toolkit/issues/2564)
- Node.js の開発要件は 24.15 以降の 24 系、または 26 以降とする。CI は Node.js 24 を使い、脆弱性監査はローカル QA に含める。

## 監査結果

| 確認項目 | 結果 |
| --- | --- |
| Windows での `npm run qa` | Node.js 24.20.0 で 10 ゲート通過 |
| Linux コンテナでの `npm run qa:ci` | Node.js 24.20.0 でクリーンインストール後に 9 ゲート通過 |
| Jest | 両環境で 19 スイート、145 テスト成功。行カバレッジは Windows で 54.69%、Linux で 54.55%。文、分岐、関数も両環境で 50% 以上 |
| 依存レイヤーと重複 | レイヤー違反 0 件。本体とテストの重複は各 0 件 |
| 依存関係 | 初回の脆弱性 54 件から 0 件に解消。Linux のクリーンインストールで非推奨警告なし |
| 成果物 | `dist/frontend.bundle.js`、`build/bundle.js`、`docs/typedoc-md/README.md` を生成 |
| ミューテーションテスト | 設定の読み込み、Jest 用タイムアウト、閾値を確認。スコア計測は未実施 |
| Playwright | 45 テストの検出を確認。ブラウザ実行は未実施 |

Biome のスタイル警告、Passport が要求するコールバック署名の ESLint 警告、Webpack の依存パッケージに関する警告、TypeDoc の `Router` 参照警告が残る。ゲートの終了コードと警告の詳細は `.cache/qa-last.log` に保存される。
