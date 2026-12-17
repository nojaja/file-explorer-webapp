import express from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getUserPermissions, getRootPathById } from "../services/authorizationService.js";
import { isValidWindowsName, resolveStorageDirectory, resolveStoragePath } from "../services/storagePath.js";
import { receiveUpload, UploadError } from "../services/uploadStream.js";

const router = express.Router();
const MAX_ACTIVE_UPLOADS = 4;
let activeUploads = 0;

// helper: リクエストから email を抽出
function _extractEmailFromRequest(req) {
  const user = req.user || req.session?.passport?.user?.profile || req.session?.user;
  if (!user) return req.session?.email || null;
  if (user.profile?.email) return user.profile.email; // Hydra
  if (user.email) return user.email; // GitLab
  if (user.username) return user.username; // その他
  return req.session?.email || null;
}

function rejectUpload(res, status, error) {
  if (!res.req.complete) res.set('Connection', 'close');
  res.status(status).json({ error });
}

async function prepareTargetDirectory(rootPathId, relativePath) {
  const configuredRoot = getRootPathById(rootPathId);
  if (!configuredRoot) throw new UploadError(400, 'ROOT_PATHが見つかりません');
  const root = path.resolve(configuredRoot);
  let segments;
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
    await fs.mkdir(child).catch(error => {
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

function validateFilename(filename) {
  if (filename === '.' || filename === '..' || /[/\\\p{Cc}]/u.test(filename) ||
    (process.platform === 'win32' && !isValidWindowsName(filename))) {
    throw new UploadError(400, 'ファイル名が不正です');
  }
}

async function removeTemporaryDirectory(directory) {
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
}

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

async function handleUpload(req, res, email) {
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  req.once('error', disconnect);
  res.once('close', disconnect);
  activeUploads++;
  try {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'file-explorer-upload-'));
    let uploaded;
    try {
      const { fields, files } = await receiveUpload(req, directory, controller);
      uploaded = await saveFiles(email, fields, files, controller.signal);
    } finally {
      await removeTemporaryDirectory(directory);
    }
    if (!res.destroyed) res.json({ success: true, uploaded });
  } catch (error) {
    if (error instanceof UploadError) {
      if (!res.destroyed) rejectUpload(res, error.status, error.message);
      return;
    }
    if (error.name === 'AbortError' && res.destroyed) return;
    console.error('[upload] エラー', error);
    if (!res.destroyed) rejectUpload(res, 500, 'アップロード失敗');
  } finally {
    activeUploads--;
    res.off('close', disconnect);
    req.off('error', disconnect);
  }
}

router.post('/', (req, res) => {
  const email = _extractEmailFromRequest(req);
  if (!email) return rejectUpload(res, 401, '未認証です');
  if (!req.is('multipart/form-data')) return rejectUpload(res, 400, 'アップロードフォームが不正です');
  if (activeUploads >= MAX_ACTIVE_UPLOADS) return rejectUpload(res, 503, 'アップロードが混み合っています');
  return handleUpload(req, res, email);
});

export default router;
