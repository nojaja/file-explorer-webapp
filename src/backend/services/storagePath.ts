import fs from 'node:fs/promises';
import path from 'node:path';

/** 保存領域の境界やパス規則に違反した操作をファイルシステムの失敗と区別する。 */
export class StoragePathError extends Error {}

/**
 * 正規化した相対パスから、対象が保存領域内にあるかを判定する。
 * @param root 保存領域の基準パス
 * @param candidate 保存領域内か確認するパス
 * @param {{allowRoot?: boolean}} [options] 保存領域自体を範囲内として認めるかどうか
 * @returns 対象が保存領域内にあるかどうか
 */
export function isPathWithinRoot(root: string, candidate: string, { allowRoot = true }: { allowRoot?: boolean } = {}) {
  const relative = path.relative(root, candidate);
  if (relative === '') return allowRoot && root === candidate;
  return (
    !path.isAbsolute(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    path.join(root, relative) === candidate
  );
}

/**
 * Windows の予約名や末尾の制限に従ってファイル名を確認する。
 * @param name 検証するファイルまたはディレクトリの名前
 * @returns Windows 上で使用できる名前かどうか
 */
export function isValidWindowsName(name: string) {
  return (
    !/[<>:"|?*\p{Cc}]|[. ]$/u.test(name) &&
    !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/iu.test(name)
  );
}

/**
 * 利用者の相対パスを解決し、保存領域外へ向かう入力を拒否する。
 * @param root 保存領域の基準パス
 * @param relativePath 保存領域からの相対パス
 * @param options 操作時のオプション
 * @param options.allowRoot 保存領域のルートを許可するかどうか
 * @returns 保存領域内で解決した絶対パス
 */
export function resolveStoragePath(root: string, relativePath: unknown, options?: { allowRoot?: boolean }) {
  if (typeof relativePath !== 'string' || relativePath.includes('\0')) {
    throw new StoragePathError('不正なパス指定です。');
  }
  if (
    process.platform === 'win32' &&
    relativePath
      .split(/[/\\]/u)
      .some((segment) => segment && segment !== '.' && segment !== '..' && !isValidWindowsName(segment))
  ) {
    throw new StoragePathError('不正なパス指定です。');
  }

  // API の先頭スラッシュは保存領域のルートを表す。
  const candidate = path.resolve(root, `.${path.sep}${relativePath}`);
  if (!isPathWithinRoot(root, candidate, options)) {
    throw new StoragePathError('パストラバーサル検出: 不正なパスです');
  }
  return candidate;
}

/**
 * 実体をたどってディレクトリを解決し、リンク先も保存領域内にあることを確認する。
 * @param root 保存領域の基準パス
 * @param directory 作業対象のディレクトリ
 * @returns 検証済みディレクトリの実体パス
 */
export async function resolveStorageDirectory(root: string, directory: string) {
  const realRoot = await fs.realpath(root);
  const realDirectory = directory === root ? realRoot : await fs.realpath(directory);
  if (!isPathWithinRoot(realRoot, realDirectory)) {
    throw new StoragePathError('不正なパスへのアクセス。');
  }
  return realDirectory;
}

/**
 * ファイル操作の対象を解決し、必要に応じて親ディレクトリの実体を検証する。
 * @param root 保存領域の基準パス
 * @param relativePath 保存領域からの相対パス
 * @param {{resolveParent?: boolean}} [options] 対象の親ディレクトリを解決するかどうか
 * @returns 検証済みの操作対象の絶対パス
 */
export async function resolveStorageTarget(
  root: string,
  relativePath: string,
  { resolveParent = false }: { resolveParent?: boolean } = {},
) {
  const target = resolveStoragePath(root, relativePath, { allowRoot: !resolveParent });
  if (resolveParent) {
    // 削除は最終要素そのものを操作するため、リンク先を解決しない。
    const realParent = await resolveStorageDirectory(root, path.dirname(target));
    return path.join(realParent, path.basename(target));
  }
  return resolveStorageDirectory(root, target);
}
