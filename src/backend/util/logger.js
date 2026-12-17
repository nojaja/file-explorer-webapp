import { randomUUID } from 'node:crypto';

const requestIds = new WeakMap();
const providers = new Set(['gitlab', 'hydra', 'github', 'none']);
const secretFields = new Map(Object.entries({
  accesstoken: 'access_token',
  refreshtoken: 'refresh_token',
  idtoken: 'id_token',
  token: 'token',
  authorization: 'authorization',
  cookie: 'cookie',
  setcookie: 'set_cookie',
  sessionid: 'session_id',
  clientsecret: 'client_secret',
  gitlabclientsecret: 'client_secret',
  hydraclientsecret: 'client_secret',
  githubclientsecret: 'client_secret',
  code: 'code',
  state: 'state',
  oauth2states: 'state',
  loginchallenge: 'login_challenge',
  consentchallenge: 'consent_challenge'
}));

export function assignRequestId(req, res, next) {
  const requestId = randomUUID();
  requestIds.set(req, requestId);
  res.setHeader('X-Request-Id', requestId);
  next();
}

function maskSecrets(secrets) {
  const masked = {};
  for (const [name, value] of Object.entries(secrets ?? {})) {
    const field = secretFields.get(name.toLowerCase().replace(/[-_]/g, ''));
    if (field && value !== null && value !== undefined) masked[field] = '*****';
  }
  return masked;
}

function isHttpStatus(status) {
  return Number.isInteger(status) && status >= 100 && status <= 599;
}

function createRecord(event, { req, provider, status }) {
  const record = { event };
  const requestId = requestIds.get(req);
  if (requestId) record.requestId = requestId;
  if (providers.has(provider)) record.provider = provider;
  if (isHttpStatus(status)) record.status = status;
  return record;
}

function classifyError(error) {
  if (error?.type === 'entity.parse.failed') return 'invalid_request_body';
  if (error instanceof SyntaxError) return 'invalid_json';
  return 'operation_failed';
}

// Project only the supported fields onto the record before serialization.
function serialize(event, fields = {}) {
  const { req, provider, status, count, secrets, error } = fields;
  const record = createRecord(event, { req, provider, status: status ?? error?.status });
  if (Number.isSafeInteger(count) && count >= 0) record.count = count;
  if (Object.hasOwn(fields, 'error')) record.reason = classifyError(error);
  return JSON.stringify({ ...record, ...maskSecrets(secrets) });
}

export const logger = {
  info(event, fields) {
    console.log(serialize(event, fields));
  },
  warn(event, fields) {
    console.warn(serialize(event, fields));
  },
  error(event, fields) {
    console.error(serialize(event, fields));
  }
};
