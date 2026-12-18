import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { createRootPathAuthorizationMiddleware } from '../middlewares/authMiddleware.ts';
import { getRootPathPhysicalDir } from '../services/listService.ts';
import { isValidWindowsName, resolveStorageDirectory, resolveStoragePath } from '../services/storagePath.ts';
import { logger } from '../util/logger.ts';

const router = express.Router();

// POST /api/rename
const authorizeRename = createRootPathAuthorizationMiddleware('rename', (req) => req.body?.rootPathId);
router.post('/', authorizeRename, async (req, res) => {
  try {
    const { path: filePath, newName } = req.body;
    _validateRenameInput(filePath, newName);
    await _performRename({ filePath, newName, rootPathId: req.authorizedRootPathId });

    logger.info('file.rename.succeeded', { req, status: 200 });
    res.json({ ok: true });
  } catch (e) {
    logger.warn('file.rename.failed', { req, status: 400 });
    res.status(400).json({ error: e.code ? '名前を変更できませんでした。' : e.message });
  }
});

/**
 * 名前変更の入力を検証し、ファイル操作を始める前に不正な名前を拒否する。
 * @param filePath 操作対象のファイルパス
 * @param newName 変更後のファイル名
 */
function _validateRenameInput(filePath, newName) {
  if (typeof filePath !== 'string' || !filePath || typeof newName !== 'string') {
    throw new Error('パラメータ不足');
  }
  if (!newName.trim()) throw new Error('名前は空にできません');
  if (
    newName === '.' ||
    newName === '..' ||
    /[/\\:*?"<>|\p{Cc}]/u.test(newName) ||
    (process.platform === 'win32' && !isValidWindowsName(newName))
  ) {
    throw new Error('名前に不正な文字が含まれています');
  }
}

/**
 * 認可済み保存領域内で変更元と変更先を解決してから名前を変更する。
 * @param {{filePath: string, newName: string, rootPathId: string}} input 名前変更の要求項目
 */
async function _performRename({
  filePath,
  newName,
  rootPathId,
}: {
  filePath: string;
  newName: string;
  rootPathId: string;
}) {
  const rootDir = getRootPathPhysicalDir(rootPathId);
  if (!rootDir) throw new Error('ROOT_PATHが見つかりません');

  const absPath = resolveStoragePath(rootDir, filePath, { allowRoot: false });
  const dir = await resolveStorageDirectory(rootDir, path.dirname(absPath));
  const source = path.join(dir, path.basename(absPath));
  const newAbsPath = path.join(dir, newName);

  try {
    await fs.lstat(newAbsPath);
    throw new Error('同名のファイルまたはフォルダが既に存在します');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  await fs.rename(source, newAbsPath);
}

export default router;
