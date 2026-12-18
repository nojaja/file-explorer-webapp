import type { Dirent, Stats } from 'node:fs';

/**
 * 一覧と検索結果で共通の項目を生成する。取得した Stats は保持しない。
 * @param name 一覧の表示名
 * @param entry 項目の種類を判定する情報
 * @param stat ファイル情報
 * @param filePath 操作用の保存領域内パス
 * @returns 一覧の項目
 */
export function toFileEntry(name: string, entry: Dirent | Stats, stat: Stats, filePath: string) {
  return {
    name,
    type: entry.isDirectory() ? ('dir' as const) : ('file' as const),
    size: entry.isFile() ? stat.size : undefined,
    mtime: stat.mtime.toISOString(),
    path: filePath,
  };
}
