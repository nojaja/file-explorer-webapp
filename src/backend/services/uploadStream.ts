import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Busboy from 'busboy';

const MAX_FILES = 32;
const MAX_FIELD_BYTES = 8 * 1024;
const MAX_REQUEST_BYTES = 512 * 1024 * 1024;

/** アップロードの失敗理由と HTTP 状態を保持し、ルートが適切な応答を返せるようにする。 */
export class UploadError extends Error {
  readonly status: number;
  /**
   * 解析処理で決まった状態コードとメッセージをアップロードエラーに保存する。
   * @param status HTTP 状態コード
   * @param message 状態を示すメッセージ
   */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * サイズや件数の上限を超えた要求に共通のアップロードエラーを作る。
 * @returns 許容量を超えた要求のアップロードエラー
 */
function limitExceeded() {
  return new UploadError(413, 'アップロードの上限を超えています');
}

/**
 * マルチパートの形式に不備がある場合に使うアップロードエラーを作る。
 * @returns 形式不正のアップロードエラー
 */
function invalidForm() {
  return new UploadError(400, 'アップロードフォームが不正です');
}

/**
 * アップロード用のマルチパート解析器を制限付きで初期化する。
 * @param headers アップロード要求の HTTP ヘッダー
 * @returns 制限付きのマルチパート解析器
 */
function createParser(headers) {
  try {
    return Busboy({
      headers,
      defParamCharset: 'utf8',
      limits: { files: MAX_FILES, fields: 2, fieldSize: MAX_FIELD_BYTES + 1 },
    });
  } catch {
    throw invalidForm();
  }
}

/**
 * 要求全体のサイズを数え、上限超過時に一時ファイルへの書き込みを止める。
 * @param maxBytes アップロード要求の最大バイト数
 * @returns 要求のバイト数を検証するストリーム
 */
function limitRequestBytes(maxBytes) {
  let received = 0;
  return new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) return callback(limitExceeded());
      callback(null, chunk);
    },
  });
}

/**
 * ファイル保存先の指定に必要なフォーム項目を集める。
 * @param parser マルチパート解析器
 * @param stop 解析処理を停止する関数
 * @returns 解析器から取得したフォーム項目
 */
function collectFields(parser, stop) {
  const fields = Object.create(null);
  parser.on('field', (name, value, { valueTruncated }) => {
    if (valueTruncated) return stop(limitExceeded());
    if ((name !== 'rootPathId' && name !== 'path') || Object.hasOwn(fields, name)) {
      return stop(invalidForm());
    }
    fields[name] = value;
  });
  return fields;
}

/**
 * 受信ファイルを一時領域へ流し、保存処理が使用する項目を集める。
 * @param parser マルチパート解析器
 * @param directory 作業対象のディレクトリ
 * @param controller 受信処理を中断するコントローラー
 * @returns 一時ファイルの情報と書き込み処理
 */
function collectFiles(parser, directory, controller) {
  const { signal } = controller;
  const files = [];
  const writes = [];
  parser.on('file', (field, stream, { filename }) => {
    if (signal.aborted || field !== 'files') {
      stream.resume();
      controller.abort(invalidForm());
      return;
    }
    if (!filename) return stream.resume();
    const temporaryPath = path.join(directory, String(files.length));
    files.push({ filename, temporaryPath });
    const destination = createWriteStream(temporaryPath, { flags: 'wx' });
    destination.on('error', (error) => controller.abort(error));
    writes.push(
      pipeline(stream, destination, { signal }).catch((error) => {
        // An incomplete part also fails its file stream.
        controller.abort(error.code ? error : invalidForm());
      }),
    );
  });
  return { files, writes };
}

/**
 * 要求のサイズ制限、フォーム解析、一時ファイルへの書き込みをまとめて実行する。
 * @param req HTTP リクエスト
 * @param directory 作業対象のディレクトリ
 * @param controller 受信処理を中断するコントローラー
 * @param maxBytes アップロード要求の最大バイト数
 * @returns 受信したフォーム項目と一時ファイルの情報
 */
export async function receiveUpload(req, directory, controller, maxBytes = MAX_REQUEST_BYTES) {
  const { signal } = controller;
  signal.throwIfAborted();
  const parser = createParser(req.headers);
  const meter = limitRequestBytes(maxBytes);
  const stop = (reason) => controller.abort(reason);
  const fields = collectFields(parser, stop);
  const { files, writes } = collectFiles(parser, directory, controller);
  parser.on('filesLimit', () => stop(limitExceeded()));
  parser.on('fieldsLimit', () => stop(limitExceeded()));
  meter.on('error', stop);
  parser.on('error', () => stop(invalidForm()));

  // Keep the HTTP request out of pipeline so its socket can return an error response.
  const parsed = pipeline(meter, parser, { signal });
  req.pipe(meter);
  try {
    await parsed;
  } finally {
    req.unpipe(meter);
    await Promise.all(writes);
    signal.throwIfAborted();
  }
  return { fields, files };
}
