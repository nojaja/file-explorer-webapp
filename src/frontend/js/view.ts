import Handlebars from 'handlebars';
import promisedHandlebars from 'promised-handlebars';

/**
 * CustomHandlebarsFactory - 拡張されたHandlebarsインスタンス
 */
export class CustomHandlebarsFactory {
  readonly handlebars = promisedHandlebars(Handlebars, { Promise });
  readonly templateCache = new Map<string, (context: object) => Promise<string>>();

  constructor() {
    this.init();
  }

  /** テンプレートのコンパイルに先立ち、描画で使うヘルパーを登録する。 */
  init() {
    this.registerHelpers();
  }

  /**
   * 独自ヘルパーの登録
   */
  registerHelpers() {
    // concat: 文字列結合ヘルパー
    this.handlebars.registerHelper('concat', function () {
      // 最後の引数はoptionsオブジェクト
      return Array.from(arguments).slice(0, -1).join('');
    });
    // breaklines: 改行を<br />に変換
    this.handlebars.registerHelper('breaklines', (text) => {
      if (!text) return '';
      const ret = Handlebars.Utils.escapeExpression(text).replace(/\n/g, '<br />');
      return new Handlebars.SafeString(ret);
    });
    // log:ログ出力用ヘルパー
    // 記載例： {{log var1 var2}}
    this.handlebars.registerHelper('log', (arg1, arg2) => {
      console.log('[Handlebars Helper Log]', arg1, arg2);
      return '';
    });
  }

  /**
   * テンプレートファイルを取得してコンパイル
   * @param {string} templateName - テンプレート名（拡張子なし）
   * @returns {Promise<Function>} - コンパイル済みテンプレート関数
   */
  async getPageTemplate(templateName: string) {
    const cached = this.templateCache.get(templateName);
    if (cached) return cached;

    try {
      const url = `./assets/${templateName}.tmp`;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`テンプレート取得失敗: ${url} (${response.status})`);
      }

      const templateSource = await response.text();
      const template = this.handlebars.compile(templateSource);

      // キャッシュに保存
      this.templateCache.set(templateName, template);
      return template;
    } catch (error) {
      console.error(`[CustomHandlebarsFactory] テンプレート取得エラー (${templateName}):`, error);
      throw error;
    }
  }

  /**
   * テンプレートキャッシュをクリア
   */
  clearTemplateCache() {
    this.templateCache.clear();
  }
}

// グローバルインスタンス
const handlebarsFactory = new CustomHandlebarsFactory();

/**
 * テンプレートをレンダリングしてHTML文字列を取得
 * @param {string} templateName - テンプレート名
 * @param {Object} context - テンプレートに渡すデータ
 * @returns {Promise<string>} - レンダリング済みHTML文字列
 */
export async function renderTemplate(templateName: string, context: object = {}) {
  try {
    const template = await handlebarsFactory.getPageTemplate(templateName);
    // promised-handlebarsのtemplate関数は常にPromiseを返すため、awaitが必要
    const html = await template(context);
    return html;
  } catch (error) {
    console.error(`[renderTemplate] レンダリングエラー (${templateName}):`, error);
    throw error;
  }
}

export { handlebarsFactory };
