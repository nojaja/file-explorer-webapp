import path from "path";
import fs from "fs/promises";
import { createReadStream } from "fs";
import { pipeline } from "stream/promises";
import archiver from "archiver";
import { getRootPathById } from "./authorizationService.js";
import { resolveStorageTarget, StoragePathError } from "./storagePath.js";

export function downloadFile(req, res) {
  return _download(req, res, false);
}

export function downloadFolderZip(req, res) {
  return _download(req, res, true);
}

async function _download(req, res, zip) {
  const relPath = req.query.path;
  if (typeof relPath !== 'string' || !relPath) {
    return res.status(400).json({ error: "path必須" });
  }

  const notFound = zip ? "フォルダが存在しません" : "ファイルが存在しません";
  try {
    const root = getRootPathById(req.authorizedRootPathId);
    if (!root) return res.status(400).json({ error: "有効な保存領域 ID を指定してください。" });

    const target = await resolveStorageTarget(path.resolve(root), relPath);
    const stat = await fs.stat(target);
    if (zip ? !stat.isDirectory() : !stat.isFile()) {
      return res.status(404).json({ error: notFound });
    }

    const fileName = encodeURIComponent(path.basename(relPath) || req.authorizedRootPathId);
    if (zip) {
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${fileName}.zip`);
      await _streamZip(target, res);
    } else {
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${fileName}`);
      await pipeline(createReadStream(target), res);
    }
  } catch (error) {
    return _respondDownloadError(res, error, notFound);
  }
}

function _respondDownloadError(res, error, notFound) {
  if (res.headersSent || res.destroyed) {
    if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error("ダウンロード中にエラー:", error);
    return;
  }
  if (error instanceof StoragePathError) return res.status(403).json({ error: error.message });
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
    return res.status(404).json({ error: notFound });
  }
  console.error("ダウンロード中にエラー:", error);
  return res.status(500).json({ error: "ダウンロード中にエラーが発生しました。" });
}

async function _streamZip(target, res) {
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.directory(target, false, entry => entry.stats.isSymbolicLink() ? false : entry);
  try {
    await Promise.all([pipeline(archive, res), archive.finalize()]);
  } finally {
    archive.abort();
  }
}
