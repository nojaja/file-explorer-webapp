import path from "path";
import fs from "fs/promises";
import { getRootPathById } from "./authorizationService.js";
import { resolveStorageTarget, StoragePathError } from "./storagePath.js";

export async function deleteFile(req, res) {
  const relPath = req.query.path;
  if (typeof relPath !== 'string' || !relPath) {
    return res.status(400).json({ error: "path必須" });
  }

  try {
    const root = getRootPathById(req.authorizedRootPathId);
    if (!root) return res.status(400).json({ error: "有効な保存領域 ID を指定してください。" });

    const target = await resolveStorageTarget(path.resolve(root), relPath, { resolveParent: true });
    await _removePath(target);
    return res.json({ success: true });
  } catch (error) {
    if (error instanceof StoragePathError) return res.status(403).json({ error: error.message });
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return res.status(404).json({ error: "対象が存在しません" });
    }
    console.error("ファイル削除中にエラー:", error);
    return res.status(500).json({ error: "ファイル削除中にエラーが発生しました。" });
  }
}

async function _removePath(p) {
  const stat = await fs.lstat(p);
  if (!stat.isDirectory()) {
    await fs.unlink(p);
    return;
  }

  // 大きいディレクトリでも配下を一括保持せず、深さ優先で順次削除する。
  const stack = [{ dirPath: p, scanned: false }];

  while (stack.length > 0) {
    const current = stack[stack.length - 1];
    if (!current.scanned) {
      current.scanned = true;
      const dir = await fs.opendir(current.dirPath);
      for await (const entry of dir) {
        const entryPath = path.join(current.dirPath, entry.name);
        if (entry.isDirectory()) {
          stack.push({ dirPath: entryPath, scanned: false });
          continue;
        }
        await fs.unlink(entryPath);
      }
      continue;
    }

    stack.pop();
    await fs.rmdir(current.dirPath);
  }
}
