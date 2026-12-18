// 認証プロバイダ設定ユーティリティ
// FQDNとプロバイダ名から認証設定を取得する
import fs from 'node:fs';
import path from 'node:path';
import * as sourceMapSupport from 'source-map-support';

//デバッグ用のsourceMap設定
sourceMapSupport.install();
// 認証プロバイダー設定ファイルのパス
const CONFIG_PATH =
  process.env.AUTHORIZATION_PROVIDER_CONFIG_PATH ||
  path.resolve(process.cwd(), 'conf/authorization-provider-config.json');
let configCache = null;

/**
 * プロバイダー設定を読み込み、同じプロセス内でファイルの再読込を避ける。
 * @returns 設定ファイルから読み込んだプロバイダー定義
 */
function loadConfig() {
  if (configCache) return configCache;
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`設定ファイルが見つかりません: ${CONFIG_PATH}`);
  }
  const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
  configCache = JSON.parse(raw);
  return configCache;
}

/**
 * FQDNとプロバイダ名から認証設定を取得する
 * @param {string} fqdn req.headers.host など
 * @param {string} providerName 'GITLAB' など（大文字）
 * @returns {object|null} 設定オブジェクト（なければnull）
 */
export function getAuthProviderConfig(fqdn: string, providerName: string) {
  const config = loadConfig();
  if (!config.providers) return null;
  // 完全一致優先、なければdefault
  const fqdnConfig = config.providers[fqdn] || {};
  let providerConfig = fqdnConfig[providerName] || fqdnConfig[providerName?.toLowerCase()];
  if (!providerConfig && config.providers.default) {
    providerConfig = config.providers.default[providerName] || config.providers.default[providerName?.toLowerCase()];
  }
  return providerConfig || null;
}

// 使用例:
// const cfg = getAuthProviderConfig(req.headers.host, 'GITLAB');
// if (cfg && cfg.enabled) { ... }
