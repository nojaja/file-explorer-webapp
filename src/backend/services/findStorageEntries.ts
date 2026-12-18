import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { toFileEntry } from './fileEntry.ts';
import { isPathWithinRoot, isValidWindowsName, resolveStoragePath, StoragePathError } from './storagePath.ts';

const MAX_PATTERN_LENGTH = 4096;
const MAX_PATTERN_DEPTH = 32;
const MAX_VISITED_ENTRIES = 100_000;
const MAX_MATCHES = 50_000;
const SEARCH_CONCURRENCY = 4;

type PathPart = (name: string) => boolean;
type Pattern = (PathPart | null)[];
type Search = {
  root: string;
  base: string;
  pattern: Pattern;
  directoriesOnly: boolean;
  visited: number;
  files: ReturnType<typeof toFileEntry>[];
  signal: AbortSignal;
};
type SearchEntry = { candidate: string; matches: boolean; descend: boolean; positions: Set<number> };

/**
 * 検索パターンの単一要素がパスとして使用できるかを確認する。
 * @param part 検索パターンの要素
 * @returns 要素が安全な形式かどうか
 */
function isValidPatternPart(part: string) {
  if (!part || part === '.' || part === '..' || /[\\:\p{Cc}]/u.test(part)) return false;
  return process.platform !== 'win32' || isValidWindowsName(part.replaceAll('*', 'a'));
}

/**
 * 検索パターンの各要素を、保存領域内で安全に解釈できる形式に制限する。
 * @param pattern 保存領域内の検索パターン
 * @returns パス要素、最初のワイルドカードの位置、ディレクトリ限定の指定
 */
function parsePattern(pattern: string) {
  const directoriesOnly = pattern.endsWith('/');
  const parts = pattern.replace(/^\/|\/$/gu, '').split('/');
  const firstWildcard = parts.findIndex((part) => part.includes('*'));
  if (pattern.length > MAX_PATTERN_LENGTH || parts.length > MAX_PATTERN_DEPTH || firstWildcard < 0) {
    throw new StoragePathError('検索パターンが不正です。');
  }
  if (!parts.every(isValidPatternPart)) {
    throw new StoragePathError('検索パスに使用できない要素が含まれています。');
  }
  return { parts, firstWildcard, directoriesOnly };
}

/**
 * ワイルドカードを挟んだリテラルを順に照合し、正規表現のバックトラックを避ける。
 * @param part パターンの単一パス要素
 * @returns 単一の項目名が一致するかを判定する関数
 */
function compilePart(part: string): PathPart {
  if (!part.includes('*')) return (name) => name === part;
  const [prefix, ...pieces] = part.split(/\*+/u);
  const suffix = pieces.pop();
  return (name) => {
    const end = name.length - suffix.length;
    if (end < prefix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) return false;
    let offset = prefix.length;
    for (const piece of pieces) {
      const index = name.indexOf(piece, offset);
      if (index < 0 || index + piece.length > end) return false;
      offset = index + piece.length;
    }
    return true;
  };
}

/**
 * 現在の照合位置と、グロブスターが0階層に一致したときの位置を加える。
 * @param pattern null をグロブスターとして表した検索パターン
 * @param positions 次に照合できる位置の集合
 * @param index 照合位置
 */
function includePosition(pattern: Pattern, positions: Set<number>, index: number) {
  positions.add(index);
  while (pattern[index] === null) {
    index += 1;
    positions.add(index);
  }
}

/**
 * 1つの名前に対し、グロブスターで同じ位置に留まる場合と、名前の一致で進む場合を集める。
 * @param pattern 検索パターン
 * @param positions 親ディレクトリで有効な照合位置
 * @param name 照合する項目名
 * @returns この項目で到達した照合位置
 */
function matchName(pattern: Pattern, positions: Set<number>, name: string) {
  const next = new Set<number>();
  for (const index of positions) {
    const part = pattern[index];
    if (part === null) includePosition(pattern, next, index);
    else if (part?.(name)) includePosition(pattern, next, index + 1);
  }
  return next;
}

/**
 * 解決結果が領域内の同じパスを指す場合だけ、検索でその項目を扱う。
 * @param root 保存領域の実パス
 * @param candidate 確認する絶対パス
 * @returns パスがリンクなどで置き換わっていないかどうか
 */
async function isDirectPath(root: string, candidate: string) {
  const real = await fs.realpath(candidate);
  return real === candidate && isPathWithinRoot(root, real);
}

/**
 * 固定部分を1階層ずつ検証して検索起点を解決する。
 * @param root 保存領域の実パス
 * @param parts ワイルドカードより前のパス要素
 * @returns 検索起点の絶対パス
 */
async function resolveSearchBase(root: string, parts: string[]) {
  let directory = root;
  for (const part of parts) {
    directory = resolveStoragePath(directory, part);
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || !(await isDirectPath(root, directory))) {
      throw new StoragePathError('検索起点にアクセスできません。');
    }
  }
  return directory;
}

/**
 * 照合中のディレクトリから、条件に一致する項目か次に走査する項目を順に取り出す。
 * @param search 走査件数と照合パターン
 * @param directory 実パスを検証済みのディレクトリ
 * @param positions 未完了の照合位置
 * @yields 一致または走査の候補
 */
async function* scanDirectory(search: Search, directory: string, positions: Set<number>) {
  search.signal.throwIfAborted();
  const entries = await fs.opendir(directory);
  try {
    for (let entry = await entries.read(); entry; entry = await entries.read()) {
      search.signal.throwIfAborted();
      if (++search.visited > MAX_VISITED_ENTRIES) throw new StoragePathError('検索範囲が上限を超えました。');
      const isDirectory = entry.isDirectory();
      if (!(isDirectory || (!search.directoriesOnly && entry.isFile()))) continue;
      const next = matchName(search.pattern, positions, entry.name);
      const matches = next.delete(search.pattern.length);
      const descend = isDirectory && next.size > 0;
      if (matches || descend) yield { candidate: path.join(directory, entry.name), matches, descend, positions: next };
    }
  } finally {
    await entries.close();
  }
}

/**
 * 一致した項目のメタデータを API の形式で保存する。
 * @param search 保存領域と結果
 * @param candidate 項目の絶対パス
 * @param stat 項目のメタデータ
 */
function addMatch(search: Search, candidate: string, stat: Stats) {
  if (!(stat.isDirectory() || (!search.directoriesOnly && stat.isFile()))) return;
  if (search.files.length >= MAX_MATCHES) throw new StoragePathError('検索結果が上限を超えました。');
  const name = path.relative(search.base, candidate).split(path.sep).join('/');
  const filePath = search.base === search.root ? name : path.relative(search.root, candidate).split(path.sep).join('/');
  search.files.push(toFileEntry(name, stat, stat, filePath));
}

/**
 * 項目を検証し、走査する枝はその場で深さ優先に処理する。
 * @param search 検索条件と結果
 * @param entry 照合で見つかった項目
 */
async function visitEntry(search: Search, entry: SearchEntry) {
  search.signal.throwIfAborted();
  const { candidate, matches, descend, positions } = entry;
  const stat = matches ? await fs.lstat(candidate) : undefined;
  if (stat?.isSymbolicLink() || !(await isDirectPath(search.root, candidate))) return;
  if (stat) addMatch(search, candidate, stat);
  if (!descend || (stat && !stat.isDirectory())) return;
  for await (const child of scanDirectory(search, candidate, positions)) {
    await visitEntry(search, child).catch(ignoreMissingEntry);
  }
}

/**
 * 検索起点の候補を一定数ずつ並行処理し、走査待ちの枝をため込まない。
 * @param search 検索条件と結果を保持する検索状態
 */
async function walk(search: Search) {
  const positions = new Set<number>();
  includePosition(search.pattern, positions, 0);
  if (!(await isDirectPath(search.root, search.base))) {
    throw new StoragePathError('検索起点にアクセスできません。');
  }
  const stop = new AbortController();
  search.signal = AbortSignal.any([search.signal, stop.signal]);
  const pending: Promise<void>[] = [];
  try {
    for await (const entry of scanDirectory(search, search.base, positions)) {
      pending.push(
        visitEntry(search, entry)
          .catch(ignoreMissingEntry)
          .catch((error) => stop.abort(error)),
      );
      if (pending.length < SEARCH_CONCURRENCY) continue;
      await Promise.all(pending);
      pending.length = 0;
    }
  } finally {
    await Promise.all(pending);
  }
  search.signal.throwIfAborted();
}

/**
 * 走査中に移動・削除された項目を除外し、それ以外のエラーを伝える。
 * @param error ファイルシステム操作で発生したエラー
 */
function ignoreMissingEntry(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
}

/**
 * 認可済みの保存領域でパスを照合し、検索起点と一致項目を返す。
 * @param rootDir 保存領域の絶対パス
 * @param pattern 保存領域内の検索パターン
 * @param signal 検索の中断通知
 * @returns 検索起点の相対パスと一致項目
 */
export async function findStorageEntries(rootDir: string, pattern: string, signal = new AbortController().signal) {
  const { parts, firstWildcard, directoriesOnly } = parsePattern(pattern);
  const prefix = parts.slice(0, firstWildcard);
  try {
    signal.throwIfAborted();
    const root = await fs.realpath(rootDir);
    const base = await resolveSearchBase(root, prefix);
    const matchers = parts.slice(firstWildcard).map((part) => (part === '**' ? null : compilePart(part)));
    const search: Search = { root, base, pattern: matchers, directoriesOnly, visited: 0, files: [], signal };
    await walk(search);
    return { path: prefix.join('/'), files: search.files };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof StoragePathError) throw error;
    throw new StoragePathError('検索対象のディレクトリを読み取れません。', { cause: error });
  }
}
