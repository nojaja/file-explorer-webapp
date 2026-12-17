import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ZipArchive } from 'archiver';
import { getRootPathById } from './authorizationService.js';
import { resolveStorageTarget, StoragePathError } from './storagePath.js';

/**
 * 単一ファイルのダウンロードを共通のストリーミング処理に渡す。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @returns ファイル送信が完了すると解決する Promise
 */
export function downloadFile(req, res) {
  return _download(req, res, false);
}

/**
 * フォルダーを ZIP としてダウンロードする処理を呼び出す。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @returns ZIP の送信が完了すると解決する Promise
 */
export function downloadFolderZip(req, res) {
  return _download(req, res, true);
}

/**
 * 保存領域内で対象を解決し、種類に応じてファイルまたは ZIP を応答に流す。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param zip フォルダーを ZIP として送信するかどうか
 * @returns ストリーミングができない場合に送信したエラー応答
 */
async function _download(req, res, zip) {
  const relPath = req.query.path;
  if (typeof relPath !== 'string' || !relPath) {
    return res.status(400).json({ error: 'path必須' });
  }

  const notFound = zip ? 'フォルダが存在しません' : 'ファイルが存在しません';
  try {
    const root = getRootPathById(req.authorizedRootPathId);
    if (!root) return res.status(400).json({ error: '有効な保存領域 ID を指定してください。' });

    const target = await resolveStorageTarget(path.resolve(root), relPath);
    const stat = await fs.stat(target);
    if (zip ? !stat.isDirectory() : !stat.isFile()) {
      return res.status(404).json({ error: notFound });
    }

    const fileName = encodeURIComponent(path.basename(relPath) || req.authorizedRootPathId);
    if (zip) {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${fileName}.zip`);
      await _streamZip(target, res);
    } else {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`);
      await pipeline(createReadStream(target), res);
    }
  } catch (error) {
    return _respondDownloadError(res, error, notFound);
  }
}

/**
 * ダウンロード失敗を HTTP 応答に変換し、ヘッダー送信後は接続を終了する。
 * @param res HTTP 応答
 * @param error 失敗理由
 * @param notFound 対象が見つからない場合のメッセージ
 * @returns ヘッダー未送信の場合に返すエラー応答
 */
function _respondDownloadError(res, error, notFound) {
  if (res.headersSent || res.destroyed) {
    if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('ダウンロード中にエラー:', error);
    return;
  }
  if (error instanceof StoragePathError) return res.status(403).json({ error: error.message });
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
    return res.status(404).json({ error: notFound });
  }
  console.error('ダウンロード中にエラー:', error);
  return res.status(500).json({ error: 'ダウンロード中にエラーが発生しました。' });
}

/**
 * フォルダーから ZIP を生成し、全体をメモリに保持せずに応答へ流す。
 * @param target 処理対象のパス
 * @param res HTTP 応答
 */
async function _streamZip(target, res) {
  const archive = new ZipArchive({ zlib: { level: 9 } });
  archive.directory(target, false, (entry) => (entry.stats.isSymbolicLink() ? false : entry));
  try {
    await Promise.all([pipeline(archive, res), archive.finalize()]);
  } finally {
    archive.abort();
  }
}
