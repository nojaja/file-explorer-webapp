import { Server } from 'node:http';

/**
 * アプリ起動時のリクエストハンドラーを取得し、テストが通常の運用ポートを使用しないようにする。
 * @returns {Promise<Function>} Supertest に渡すリクエストハンドラー
 */
export async function loadAppWithoutListening() {
  let app;
  const listen = Server.prototype.listen;
  Server.prototype.listen = function () {
    app = this.listeners('request')[0];
    return this;
  };
  try {
    await import('../../src/backend/index.ts');
    return app;
  } finally {
    Server.prototype.listen = listen;
  }
}
