import Handlebars from 'handlebars';
import promisedHandlebars from 'promised-handlebars';

/**
 * CustomHandlebarsFactory - 拡張されたHandlebarsインスタンス
 */
export class CustomHandlebarsFactory {
  constructor() {
    // promised-handlebarsでラップしてPromise対応
    this.handlebars = promisedHandlebars(Handlebars);
    this.templateCache = new Map();
    this.init();
  }

  init() {
    this.registerHelpers();
  }

  /**
   * 独自ヘルパーの登録
   */
  registerHelpers() {
    // concat: 文字列結合ヘルパー
    this.handlebars.registerHelper('concat', function() {
      // 最後の引数はoptionsオブジェクト
      return Array.from(arguments).slice(0, -1).join('');
    });
    // breaklines: 改行を<br />に変換
    this.handlebars.registerHelper("breaklines", function (text) {
      if (!text) return '';
      const ret = Handlebars.Utils.escapeExpression(text).replace(/\n/g, '<br />');
      return new Handlebars.SafeString(ret);
    });
    // ifEquals: 2値比較の条件分岐
    this.handlebars.registerHelper('ifEquals', function (arg1, arg2, _options) {
      return (arg1 == arg2) ? _options.fn(this) : _options.inverse(this);
    });
  // log:ログ出力用ヘルパー
  // 記載例： {{log var1 var2}}
    this.handlebars.registerHelper('log', function (arg1, arg2) {
      console.log('[Handlebars Helper Log]', arg1, arg2);
      return '';
    });
  }

/**
 * テンプレートファイルを取得してコンパイル
 * @param {string} templateName - テンプレート名（拡張子なし）
 * @returns {Promise<Function>} - コンパイル済みテンプレート関数
 */
  async getPageTemplate(templateName) {
    if (this.templateCache.has(templateName)) {
      return this.templateCache.get(templateName);
    }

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
    Object.keys(this.templateCache).forEach(key => {
      delete this.templateCache[key];
    });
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
export async function renderTemplate(templateName, context = {}) {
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
