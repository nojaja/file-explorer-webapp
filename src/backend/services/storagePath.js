import fs from 'fs/promises';
import path from 'path';

export function isPathWithinRoot(root, candidate, { allowRoot = true } = {}) {
  const relative = path.relative(root, candidate);
  if (relative === '') return allowRoot && root === candidate;
  return !path.isAbsolute(relative) && relative !== '..' &&
    !relative.startsWith('..' + path.sep) && path.join(root, relative) === candidate;
}

export function isValidWindowsName(name) {
  return !/[<>:"|?*\p{Cc}]|[. ]$/u.test(name) &&
    !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/iu.test(name);
}

export function resolveStoragePath(root, relativePath, options) {
  if (typeof relativePath !== 'string' || relativePath.includes('\0')) {
    throw new Error('不正なパス指定です。');
  }
  if (process.platform === 'win32' && relativePath.split(/[/\\]/u).some(segment =>
    segment && segment !== '.' && segment !== '..' && !isValidWindowsName(segment)
  )) {
    throw new Error('不正なパス指定です。');
  }

  // API の先頭スラッシュは保存領域のルートを表す。
  const candidate = path.resolve(root, '.' + path.sep + relativePath);
  if (!isPathWithinRoot(root, candidate, options)) {
    throw new Error('パストラバーサル検出: 不正なパスです');
  }
  return candidate;
}

export async function resolveStorageDirectory(root, directory) {
  const realRoot = await fs.realpath(root);
  const realDirectory = directory === root ? realRoot : await fs.realpath(directory);
  if (!isPathWithinRoot(realRoot, realDirectory)) {
    throw new Error('不正なパスへのアクセス。');
  }
  return realDirectory;
}
