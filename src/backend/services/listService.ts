import type { Dirent, Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDefaultRootPath, getRootPathById } from './authorizationService.ts';
import { toFileEntry } from './fileEntry.ts';
import { findStorageEntries } from './findStorageEntries.ts';
import { resolveStorageDirectory, resolveStoragePath } from './storagePath.ts';

const metadataConcurrency = 4;
let activeDirectoryReads = 0;

/**
 * ROOT_PATH IDから物理パス（絶対パス）を返す
 * @param {string} rootPathId
 * @returns {string|null}
 */
export function getRootPathPhysicalDir(rootPathId: string) {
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
type FileEntry = ReturnType<typeof toFileEntry>;

type ListResult = {
  path: string;
  files: FileEntry[];
  rootPathId: string;
  rootPath: string;
};

/**
 * 一覧の項目を取得し、走査中に読み取れなくなった項目だけをスキップする。
 * @param entry 列挙済みの項目
 * @param absoluteDirectory 検証済みディレクトリの実体パス
 * @param relativeDirectory 一覧の保存領域内パス
 * @returns 一覧の項目。メタデータ取得に失敗した場合は undefined
 */
async function readFileEntry(entry: Dirent, absoluteDirectory: string, relativeDirectory: string) {
  const entryPath = path.join(absoluteDirectory, entry.name);
  let stat: Stats;
  try {
    stat = await fs.lstat(entryPath);
  } catch (error) {
    console.warn(`ファイル/ディレクトリ ${entryPath} の情報取得に失敗し、スキップする: ${error.message}`);
    return undefined;
  }
  const filePath = path.join(relativeDirectory, entry.name).split(path.sep).join('/');
  return toFileEntry(entry.name, entry, stat, filePath);
}

/**
 * 同時に走査中の一覧で I/O を分け合い、各一覧の処理も継続させる。
 * @param entries 列挙済みの項目
 * @param absoluteDirectory 検証済みディレクトリの実体パス
 * @param relativeDirectory 一覧の保存領域内パス
 * @returns メタデータを取得できた一覧の項目
 */
async function readMetadata(entries: Dirent[], absoluteDirectory: string, relativeDirectory: string) {
  const files: FileEntry[] = [];
  activeDirectoryReads += 1;
  try {
    for (let offset = 0; offset < entries.length; ) {
      const batchSize = Math.max(1, Math.floor(metadataConcurrency / activeDirectoryReads));
      const batch = entries.slice(offset, offset + batchSize);
      const results = await Promise.all(
        batch.map((entry) => readFileEntry(entry, absoluteDirectory, relativeDirectory)),
      );
      files.push(...results.filter((entry) => entry !== undefined));
      offset += batchSize;
    }
    return files;
  } finally {
    activeDirectoryReads -= 1;
  }
}

/**
 * 正規化済みのディレクトリを走査し、個別ファイルの取得失敗が一覧全体に波及しないようにする。
 * @param {string} rootDir 保存領域の絶対パス
 * @param {string} currentRelPath 一覧を取得する相対パス
 * @returns {Promise<FileEntry[]>} 一覧の項目
 */
async function readFileEntries(rootDir: string, currentRelPath: string) {
  const directory = resolveStoragePath(rootDir, currentRelPath);
  let entries: Dirent[];
  let resolvedAbsPath: string;
  try {
    resolvedAbsPath = await resolveStorageDirectory(rootDir, directory);
    entries = await fs.readdir(resolvedAbsPath, { withFileTypes: true });
  } catch (err) {
    if (!err.code) throw err;
    console.error(`ディレクトリ ${directory} の読み取りに失敗した: ${err.message}`);
    throw new Error(`ディレクトリ '${currentRelPath}' が見つからないか、アクセスできない。`, { cause: err });
  }
  return readMetadata(entries, resolvedAbsPath, currentRelPath);
}

/**
 * 保存領域と相対パスを解決して、API の一覧応答を組み立てる。
 * @param {string} relPath 一覧を取得する相対パス
 * @param {string|null} [rootPathId] 保存領域 ID。省略時は既定の保存領域を使う
 * @param {string} [pattern] ワイルドカード検索時の保存領域内パターン
 * @param {AbortSignal} [signal] 検索の中断通知
 * @returns {Promise<ListResult>} 項目と保存領域の情報
 */
export async function getList(
  relPath: string,
  rootPathId: string | null = null,
  pattern?: string,
  signal?: AbortSignal,
) {
  rootPathId ||= getDefaultRootPath()?.id;
  if (!rootPathId) throw new Error('ROOT_PATHが設定されていません');
  const ROOT_PATH = getRootPathById(rootPathId);
  if (!ROOT_PATH) throw new Error(`ROOT_PATH ID '${rootPathId}' が見つかりません`);
  const rootDir = path.resolve(ROOT_PATH);
  const listPath = relPath ?? '';
  const { path: currentRelPath, files } =
    pattern === undefined
      ? { path: listPath, files: await readFileEntries(rootDir, listPath) }
      : await findStorageEntries(rootDir, pattern, signal);
  files.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  const result: ListResult = {
    path: currentRelPath,
    files,
    rootPathId: rootPathId,
    rootPath: ROOT_PATH,
  };
  return result;
}
