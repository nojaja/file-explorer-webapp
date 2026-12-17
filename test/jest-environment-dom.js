import JestEnvironment from '@jest/environment-jsdom-abstract';
import jsdom from 'jsdom';

/** DOM を使うテストに、非推奨依存を解消した jsdom を提供する。 */
export default class DomEnvironment extends JestEnvironment {
  /**
   * Jest の設定を受け取り、プロジェクトが管理する jsdom をテスト環境に渡す。
   * @param config Jest の環境設定
   * @param context スイートの実行情報
   */
  constructor(config, context) {
    super(config, context, jsdom);
  }
}
