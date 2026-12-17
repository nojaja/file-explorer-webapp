import fs from "fs/promises";
import path from "path";
import { getRootPathById, getDefaultRootPath } from "./authorizationService.js";
import { resolveStorageDirectory, resolveStoragePath } from "./storagePath.js";
/**
 * ROOT_PATH IDから物理パス（絶対パス）を返す
 * @param {string} rootPathId
 * @returns {string|null}
 */
export function getRootPathPhysicalDir(rootPathId) {
  const relPath = getRootPathById(rootPathId);
  if (!relPath) return null;
  return path.resolve(process.cwd(), relPath);
}

/**
 * 指定されたROOT_PATH IDとパスでファイル一覧を取得
 * @param {string} relPath - 相対パス
 * @param {string} rootPathId - ROOT_PATH ID（省略時はデフォルトROOT_PATH）
 * @returns {Object} - ファイル一覧とパス情報
 */
/**
 * ファイルエントリ型
 * @typedef {Object} FileEntry
 * @property {string} name
 * @property {'dir'|'file'} type
 * @property {number|undefined} size
 * @property {string} mtime
 * @property {string} path
 */

/**
 * ファイル一覧取得結果型
 * @typedef {Object} ListResult
 * @property {string} path
 * @property {FileEntry[]} files
 * @property {string} rootPathId
 * @property {string} rootPath
 */

function toFileEntry(entry, stat, currentRelPath) {
  return {
    name: entry.name,
    type: entry.isDirectory() ? 'dir' : 'file',
    size: entry.isFile() ? stat.size : undefined,
    mtime: stat.mtime.toISOString(),
    path: path.join(currentRelPath, entry.name)
  };
}

export async function getList(relPath, rootPathId = null) {
  // ROOT_PATH IDが指定されていない場合はデフォルトを使用
  if (!rootPathId) {
    const defaultRootPath = getDefaultRootPath();
    rootPathId = defaultRootPath ? defaultRootPath.id : null;
  }
  
  if (!rootPathId) {
    throw new Error("ROOT_PATHが設定されていません");
  }
  
  // ROOT_PATH IDから実際のパスを取得
  const ROOT_PATH = getRootPathById(rootPathId);
  if (!ROOT_PATH) {
    throw new Error(`ROOT_PATH ID '${rootPathId}' が見つかりません`);
  }
  
  const rootDir = path.resolve(ROOT_PATH);
  const currentRelPath = relPath ?? "";
  const directory = resolveStoragePath(rootDir, currentRelPath);

  let entries;
  let resolvedAbsPath;
  try {
    resolvedAbsPath = await resolveStorageDirectory(rootDir, directory);
    entries = await fs.readdir(resolvedAbsPath, { withFileTypes: true });
  } catch (err) {
    if (!err.code) throw err;
    console.error(`ディレクトリ ${directory} の読み取りに失敗した: ${err.message}`);
    throw new Error(`ディレクトリ '${currentRelPath}' が見つからないか、アクセスできない。`);
  }
  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(resolvedAbsPath, entry.name);
    let stat;
    try {
      stat = await fs.lstat(entryPath);
    } catch (e) {
      console.warn(`ファイル/ディレクトリ ${entryPath} の情報取得に失敗し、スキップする: ${e.message}`);
      continue;
    }
    files.push(toFileEntry(entry, stat, currentRelPath));
  }
  files.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  /** @type {ListResult} */
  const result = {
    path: currentRelPath,
    files,
    rootPathId: rootPathId,
    rootPath: ROOT_PATH
  };
  return result;
}
