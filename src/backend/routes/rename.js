import express from "express";
import path from "path";
import fs from "fs/promises";
import { createRootPathAuthorizationMiddleware } from "../middlewares/authMiddleware.js";
import { getRootPathPhysicalDir } from "../services/listService.js";
import { isValidWindowsName, resolveStorageDirectory, resolveStoragePath } from "../services/storagePath.js";
import { logger } from "../util/logger.js";

const router = express.Router();

// POST /api/rename
const authorizeRename = createRootPathAuthorizationMiddleware('rename', req => req.body?.rootPathId);
router.post("/", authorizeRename, async (req, res) => {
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

function _validateRenameInput(filePath, newName) {
  if (typeof filePath !== 'string' || !filePath || typeof newName !== 'string') {
    throw new Error("パラメータ不足");
  }
  if (!newName.trim()) throw new Error("名前は空にできません");
  if (newName === '.' || newName === '..' || /[/\\:*?"<>|\p{Cc}]/u.test(newName) ||
      (process.platform === 'win32' && !isValidWindowsName(newName))) {
    throw new Error("名前に不正な文字が含まれています");
  }
}

async function _performRename({ filePath, newName, rootPathId }) {
  const rootDir = getRootPathPhysicalDir(rootPathId);
  if (!rootDir) throw new Error("ROOT_PATHが見つかりません");

  const absPath = resolveStoragePath(rootDir, filePath, { allowRoot: false });
  const dir = await resolveStorageDirectory(rootDir, path.dirname(absPath));
  const source = path.join(dir, path.basename(absPath));
  const newAbsPath = path.join(dir, newName);

  try {
    await fs.lstat(newAbsPath);
    throw new Error("同名のファイルまたはフォルダが既に存在します");
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  await fs.rename(source, newAbsPath);
}

export default router;
