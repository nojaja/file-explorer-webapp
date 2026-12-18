import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { getRootPathById, getUserPermissions } from '../services/authorizationService.ts';
import { isValidWindowsName, resolveStorageDirectory, resolveStoragePath } from '../services/storagePath.ts';
import { receiveUpload, UploadError } from '../services/uploadStream.ts';
import { extractRequestEmail } from '../util/requestUser.ts';

const router = express.Router();
const MAX_ACTIVE_UPLOADS = 4;
let activeUploads = 0;

/**
 * アップロードを拒否し、読み残した要求がある場合は接続を閉じる。
 * @param res HTTP 応答
 * @param status HTTP 状態コード
 * @param error 失敗理由
 */
function rejectUpload(res, status, error) {
  if (!res.req.complete) res.set('Connection', 'close');
  res.status(status).json({ error });
}

/**
 * アップロード先を保存領域内に解決し、必要なディレクトリだけを作成する。
 * @param rootPathId 保存領域 ID
 * @param relativePath 保存領域からの相対パス
 * @returns ファイルを保存するディレクトリの実体パス
 */
async function prepareTargetDirectory(rootPathId, relativePath) {
  const configuredRoot = getRootPathById(rootPathId);
  if (!configuredRoot) throw new UploadError(400, 'ROOT_PATHが見つかりません');
  const root = path.resolve(configuredRoot);
  let segments: string[];
  try {
    const target = resolveStoragePath(root, relativePath.replace(/^[/\\]+/u, ''));
    segments = path.relative(root, target).split(path.sep).filter(Boolean);
  } catch {
    throw new UploadError(400, '不正なパス');
  }

  await fs.mkdir(root, { recursive: true });
  const realRoot = await fs.realpath(root);
  let directory = realRoot;
  for (const segment of segments) {
    const child = path.join(directory, segment);
    await fs.mkdir(child).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    try {
      directory = await resolveStorageDirectory(realRoot, child);
    } catch (error) {
      if (error.code) throw error;
      throw new UploadError(400, '不正なパス');
    }
  }
  return directory;
}

/**
 * 保存先 OS とパスの規則に合わないアップロード名を拒否する。
 * @param filename 検証するファイル名
 */
function validateFilename(filename) {
  if (
    filename === '.' ||
    filename === '..' ||
    /[/\\\p{Cc}]/u.test(filename) ||
    (process.platform === 'win32' && !isValidWindowsName(filename))
  ) {
    throw new UploadError(400, 'ファイル名が不正です');
  }
}

/**
 * アップロードが使用した一時ディレクトリを削除して空き容量を回復する。
 * @param directory 作業対象のディレクトリ
 */
async function removeTemporaryDirectory(directory) {
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
}

/**
 * ステージング済みファイルを移動し、別ファイルシステムの場合もコピー完了後に公開する。
 * @param source 移動元の一時ファイルのパス
 * @param destination 公開するファイルのパス
 * @param signal 処理の中断を通知するシグナル
 */
async function moveFile(source, destination, signal) {
  signal.throwIfAborted();
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    // Complete the cross-filesystem copy before publishing it under the final name.
    const directory = await fs.mkdtemp(path.join(path.dirname(destination), '.upload-'));
    try {
      const copy = path.join(directory, 'file');
      await fs.copyFile(source, copy);
      signal.throwIfAborted();
      await fs.rename(copy, destination);
    } finally {
      await removeTemporaryDirectory(directory);
    }
  }
}

/**
 * アップロード権限とファイル名を確認してから対象の保存領域へ書き込む。
 * @param email 利用者のメールアドレス
 * @param fields フォームの項目またはログに渡す追加情報
 * @param files 保存する一時ファイルの一覧
 * @param signal 処理の中断を通知するシグナル
 * @returns 保存したファイル名の一覧
 */
async function saveFiles(email, fields, files, signal) {
  if (!fields.rootPathId) throw new UploadError(400, 'rootPathId必須');
  const permissions = getUserPermissions(email, fields.rootPathId);
  if (!permissions.canUpload) throw new UploadError(403, 'アップロード権限がありません');
  if (!files.length) throw new UploadError(400, 'ファイルがありません');
  for (const { filename } of files) validateFilename(filename);

  signal.throwIfAborted();
  const directory = await prepareTargetDirectory(fields.rootPathId, fields.path || '');
  for (const { filename, temporaryPath } of files) {
    await moveFile(temporaryPath, path.join(directory, filename), signal);
  }
  return files.map(({ filename }) => filename);
}

/**
 * 要求の中断、並行数、ステージングの後始末をまとめて管理する。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param email 利用者のメールアドレス
 */
async function handleUpload(req, res, email) {
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  req.once('error', disconnect);
  res.once('close', disconnect);
  activeUploads++;
  try {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'file-explorer-upload-'));
    let uploaded: Awaited<ReturnType<typeof saveFiles>>;
    try {
      const { fields, files } = await receiveUpload(req, directory, controller);
      uploaded = await saveFiles(email, fields, files, controller.signal);
    } finally {
      await removeTemporaryDirectory(directory);
    }
    if (!res.destroyed) res.json({ success: true, uploaded });
  } catch (error) {
    handleUploadFailure(res, error);
  } finally {
    activeUploads--;
    res.off('close', disconnect);
    req.off('error', disconnect);
  }
}

/**
 * アップロード失敗を HTTP 応答に変換し、切断後の書き込みを防ぐ。
 * @param {import('express').Response} res アップロードの応答
 * @param {Error} error 失敗理由
 */
function handleUploadFailure(res: import('express').Response, error: Error) {
  if (error instanceof UploadError) {
    if (!res.destroyed) rejectUpload(res, error.status, error.message);
    return;
  }
  if (error.name === 'AbortError' && res.destroyed) return;
  console.error('[upload] エラー', error);
  if (!res.destroyed) rejectUpload(res, 500, 'アップロード失敗');
}

router.post('/', (req, res) => {
  const email = extractRequestEmail(req);
  if (!email) return rejectUpload(res, 401, '未認証です');
  if (!req.is('multipart/form-data')) return rejectUpload(res, 400, 'アップロードフォームが不正です');
  if (activeUploads >= MAX_ACTIVE_UPLOADS) return rejectUpload(res, 503, 'アップロードが混み合っています');
  return handleUpload(req, res, email);
});

export default router;
