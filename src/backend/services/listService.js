import fs from 'node:fs/promises';
import path from 'node:path';
import { getDefaultRootPath, getRootPathById } from './authorizationService.js';
import { resolveStorageDirectory, resolveStoragePath } from './storagePath.js';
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

/**
 * 一覧表示に必要な項目を抽出し、ファイルシステムの型を API から隠す。
 * @param {import('node:fs').Dirent} entry ディレクトリエントリ
 * @param {import('node:fs').Stats} stat ファイル情報
 * @param {string} currentRelPath 一覧の相対パス
 * @returns {FileEntry} 一覧の項目
 */
function toFileEntry(entry, stat, currentRelPath) {
  return {
    name: entry.name,
    type: entry.isDirectory() ? 'dir' : 'file',
    size: entry.isFile() ? stat.size : undefined,
    mtime: stat.mtime.toISOString(),
    path: path.join(currentRelPath, entry.name),
  };
}

/**
 * 正規化済みのディレクトリを走査し、個別ファイルの取得失敗が一覧全体に波及しないようにする。
 * @param {string} rootDir 保存領域の絶対パス
 * @param {string} currentRelPath 一覧を取得する相対パス
 * @returns {Promise<FileEntry[]>} 一覧の項目
 */
async function readFileEntries(rootDir, currentRelPath) {
  const directory = resolveStoragePath(rootDir, currentRelPath);
  let entries;
  let resolvedAbsPath;
  try {
    resolvedAbsPath = await resolveStorageDirectory(rootDir, directory);
    entries = await fs.readdir(resolvedAbsPath, { withFileTypes: true });
  } catch (err) {
    if (!err.code) throw err;
    console.error(`ディレクトリ ${directory} の読み取りに失敗した: ${err.message}`);
    throw new Error(`ディレクトリ '${currentRelPath}' が見つからないか、アクセスできない。`, { cause: err });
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
  return files.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * 保存領域と相対パスを解決して、API の一覧応答を組み立てる。
 * @param {string} relPath 一覧を取得する相対パス
 * @param {string|null} [rootPathId] 保存領域 ID。省略時は既定の保存領域を使う
 * @returns {Promise<ListResult>} 項目と保存領域の情報
 */
export async function getList(relPath, rootPathId = null) {
  rootPathId ||= getDefaultRootPath()?.id;
  if (!rootPathId) throw new Error('ROOT_PATHが設定されていません');
  const ROOT_PATH = getRootPathById(rootPathId);
  if (!ROOT_PATH) throw new Error(`ROOT_PATH ID '${rootPathId}' が見つかりません`);
  const currentRelPath = relPath ?? '';
  const files = await readFileEntries(path.resolve(ROOT_PATH), currentRelPath);
  /** @type {ListResult} */
  const result = {
    path: currentRelPath,
    files,
    rootPathId: rootPathId,
    rootPath: ROOT_PATH,
  };
  return result;
}
