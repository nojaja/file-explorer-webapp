import fs from 'node:fs/promises';
import path from 'node:path';
import { getRootPathById } from './authorizationService.ts';
import { resolveStorageTarget, StoragePathError } from './storagePath.ts';

const MAX_BATCH_SIZE = 1000;
const MAX_BATCH_REQUESTS = 4;
const MAX_CONCURRENT_DELETIONS = 8;
type DeleteFailure = { status: number; error: string };
type BatchDeleteFailure = DeleteFailure & { path: string };

const waitingForDeleteSlot = [];
let activeBatches = 0;
let activeDeletions = 0;

/**
 * 要求されたファイルまたはフォルダーを認可済みの保存領域から削除する。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @returns 削除の成功または失敗を示す Express の応答
 */
export async function deleteFile(req, res) {
  const relPath = req.query.path;
  if (typeof relPath !== 'string' || !relPath) {
    return res.status(400).json({ error: 'path必須' });
  }

  const root = getRootPathById(req.authorizedRootPathId);
  if (!root) return res.status(400).json({ error: '有効な保存領域 ID を指定してください。' });

  const failure = await _deleteTarget(path.resolve(root), relPath);
  if (failure) return res.status(failure.status).json({ error: failure.error });
  return res.json({ success: true });
}

/**
 * 一括削除の入力を検証し、各項目の成功と失敗を同じ応答で返す。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @returns 一括削除の処理結果を含む Express の応答
 */
export async function deleteFiles(req, res) {
  const paths = req.body?.paths;
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    paths.length > MAX_BATCH_SIZE ||
    paths.some((item) => typeof item !== 'string' || !item) ||
    new Set(paths).size !== paths.length
  ) {
    return res.status(400).json({ error: '重複のないパスを1〜1,000件指定してください。' });
  }

  const root = getRootPathById(req.authorizedRootPathId);
  if (!root) return res.status(400).json({ error: '有効な保存領域 ID を指定してください。' });
  if (activeBatches >= MAX_BATCH_REQUESTS) {
    return res.status(503).json({ error: '一括削除が混み合っています。時間をおいて再実行してください。' });
  }

  activeBatches++;
  try {
    const rootDir = path.resolve(root);
    const results = Array<BatchDeleteFailure>(paths.length);
    for (const indexes of _groupByDepth(rootDir, paths)) {
      await _deleteBatchGroup(rootDir, paths, indexes, results);
    }
    const failures = results.filter(Boolean);
    return res.json({ deletedCount: paths.length - failures.length, failures });
  } finally {
    activeBatches--;
  }
}

/**
 * 親フォルダーの再帰削除と配下の項目の削除が競合しないよう、深い階層のグループから返す。
 * @param root 保存領域の基準パス
 * @param paths 要求された相対パス
 * @returns 階層ごとにまとめた入力位置
 */
function _groupByDepth(root: string, paths: string[]) {
  const byDepth = new Map<number, number[]>();
  for (const [index, relativePath] of paths.entries()) {
    const depth = path.resolve(root, `.${path.sep}${relativePath}`).split(path.sep).length;
    const indexes = byDepth.get(depth) ?? [];
    indexes.push(index);
    byDepth.set(depth, indexes);
  }
  return [...byDepth.entries()].sort(([a], [b]) => b - a).map(([, indexes]) => indexes);
}

/**
 * 同じ階層の対象を並行して削除し、失敗を元の入力位置に記録する。
 * @param root 保存領域の基準パス
 * @param paths 要求された相対パス
 * @param indexes この階層で処理する入力位置
 * @param results 各入力位置の失敗を記録する配列
 */
async function _deleteBatchGroup(root: string, paths: string[], indexes: number[], results: BatchDeleteFailure[]) {
  let next = 0;
  const worker = async () => {
    while (next < indexes.length) {
      const index = indexes[next++];
      await _acquireDeleteSlot();
      try {
        const failure = await _deleteTarget(root, paths[index]);
        if (failure) results[index] = { path: paths[index], ...failure };
      } finally {
        _releaseDeleteSlot();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(indexes.length, MAX_CONCURRENT_DELETIONS) }, worker));
}

/** 同時に走る削除処理の上限を守るため、空いている実行枠を待つ。 */
async function _acquireDeleteSlot() {
  if (activeDeletions < MAX_CONCURRENT_DELETIONS) {
    activeDeletions++;
    return;
  }
  await new Promise((resolve) => waitingForDeleteSlot.push(resolve));
}

/** 削除処理の実行枠を解放し、待機中の処理を再開する。 */
function _releaseDeleteSlot() {
  const next = waitingForDeleteSlot.shift();
  // 待機中の処理へ使用中の枠を引き継ぐ。
  if (next) next();
  else activeDeletions--;
}

/**
 * 削除対象を保存領域内に解決し、ファイルまたはフォルダーを削除する。
 * @param root 保存領域の基準パス
 * @param relPath 保存領域からの相対パス
 * @returns 削除に失敗した場合のエラー情報。成功時は null
 */
async function _deleteTarget(root: string, relPath: string): Promise<DeleteFailure | null> {
  try {
    const target = await resolveStorageTarget(root, relPath, { resolveParent: true });
    const stat = await fs.lstat(target);
    if (!stat.isDirectory()) await fs.unlink(target);
    else await _removeDirectory(target);
    return null;
  } catch (error) {
    if (error instanceof StoragePathError) return { status: 403, error: error.message };
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return { status: 404, error: '対象が存在しません' };
    }
    console.error('ファイル削除中にエラー:', error);
    return { status: 500, error: 'ファイル削除中にエラーが発生しました。' };
  }
}

/**
 * ディレクトリ内の項目を順に削除し、一度に大量のファイルを処理する負荷を抑える。
 * @param p 削除するディレクトリのパス
 */
async function _removeDirectory(p) {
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
