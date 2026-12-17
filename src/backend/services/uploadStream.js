import Busboy from 'busboy';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MAX_FILES = 32;
const MAX_FIELD_BYTES = 8 * 1024;
const MAX_REQUEST_BYTES = 512 * 1024 * 1024;

export class UploadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function limitExceeded() {
  return new UploadError(413, 'アップロードの上限を超えています');
}

function invalidForm() {
  return new UploadError(400, 'アップロードフォームが不正です');
}

function createParser(headers) {
  try {
    return Busboy({
      headers,
      defParamCharset: 'utf8',
      limits: { files: MAX_FILES, fields: 2, fieldSize: MAX_FIELD_BYTES + 1 }
    });
  } catch {
    throw invalidForm();
  }
}

function limitRequestBytes(maxBytes) {
  let received = 0;
  return new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) return callback(limitExceeded());
      callback(null, chunk);
    }
  });
}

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
    destination.on('error', error => controller.abort(error));
    writes.push(pipeline(stream, destination, { signal }).catch(error => {
      // An incomplete part also fails its file stream.
      controller.abort(error.code ? error : invalidForm());
    }));
  });
  return { files, writes };
}

export async function receiveUpload(req, directory, controller, maxBytes = MAX_REQUEST_BYTES) {
  const { signal } = controller;
  signal.throwIfAborted();
  const parser = createParser(req.headers);
  const meter = limitRequestBytes(maxBytes);
  const stop = reason => controller.abort(reason);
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
