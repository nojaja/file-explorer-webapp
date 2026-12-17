import checkDiskSpace from 'check-disk-space';

/**
 * 指定パスのディスク容量情報を取得（check-disk-space使用, クロスプラットフォーム対応）
 * @param {string} path - 対象パス
 * @returns {Promise<{ total: number|null, free: number|null, used: number|null, error?: string }>} 容量情報（バイト単位）
 */
export async function getDiskSpace(path) {
  try {
    // パッケージの宣言は CommonJS 用で、ESM の既定値は関数として公開される。
    const readSpace = /** @type {(directory: string) => Promise<{ size: number, free: number }>} */ (
      /** @type {unknown} */ (checkDiskSpace)
    );
    const info = await readSpace(path);
    // info: { diskPath, free, size }
    const total = info.size;
    const free = info.free;
    const used = total - free;
    return { total, free, used };
  } catch (e) {
    return { total: null, free: null, used: null, error: e.message };
  }
}
