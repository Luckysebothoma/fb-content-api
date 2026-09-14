// PATCH-MARK:phase2-logger:v1
// Zero-dependency structured logger. JSON lines in production, readable
// single-line output in development. Never logs secrets (see REDACT_KEYS).
'use strict';

const SERVICE_NAME = process.env.SERVICE_NAME || 'fb-content-intel-api';
const NODE_ENV = process.env.NODE_ENV || 'development';
const LOG_LEVEL = (process.env.LOG_LEVEL || 'info').toLowerCase();
const PID = process.pid;

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const THRESHOLD = LEVELS[LOG_LEVEL] !== undefined ? LEVELS[LOG_LEVEL] : LEVELS.info;

const REDACT_KEYS = new Set([
  'password', 'pass', 'pwd', 'secret', 'token', 'apikey', 'api_key',
  'authorization', 'auth', 'cookie', 'set-cookie', 'jwt',
  'pgpassword', 'database_url', 'connectionstring', 'connection_string',
]);

function redact(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (REDACT_KEYS.has(String(k).toLowerCase())) {
      out[k] = '[REDACTED]';
    } else if (v instanceof Error) {
      out[k] = { message: v.message, stack: v.stack, code: v.code };
    } else if (v && typeof v === 'object') {
      out[k] = redact(v, depth + 1);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function emit(level, event, meta) {
  if (LEVELS[level] < THRESHOLD) return;

  const safeMeta = redact(meta || {});
  const record = {
    timestamp: new Date().toISOString(),
    level,
    service: SERVICE_NAME,
    env: NODE_ENV,
    pid: PID,
    event,
    ...safeMeta,
  };

  const line = NODE_ENV === 'production'
    ? JSON.stringify(record)
    : (() => {
        const { timestamp, level: lvl, event: ev, ...rest } = record;
        const restStr = Object.keys(rest).length ? ' ' + JSON.stringify(rest) : '';
        return `${timestamp} [${lvl.toUpperCase()}] ${ev}${restStr}`;
      })();

  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

function child(bindings = {}) {
  return {
    debug: (event, meta) => emit('debug', event, { ...bindings, ...meta }),
    info: (event, meta) => emit('info', event, { ...bindings, ...meta }),
    warn: (event, meta) => emit('warn', event, { ...bindings, ...meta }),
    error: (event, meta) => emit('error', event, { ...bindings, ...meta }),
    child: (more) => child({ ...bindings, ...more }),
  };
}

module.exports = child();
module.exports.child = child;

