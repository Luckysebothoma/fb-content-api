// PATCH-MARK:phase2-requestid:v1
'use strict';

const crypto = require('crypto');

const HEADER_IN = 'x-request-id';
const HEADER_OUT = 'X-Request-ID';
const MAX_LEN = 100;
const SAFE_RE = /^[a-zA-Z0-9._-]+$/;

/**
 * Reuses an incoming X-Request-ID (or x-request-id) if it's a sane,
 * bounded, safely-charactered string; otherwise generates a UUID. Always
 * echoes the id back on the response so callers can correlate logs.
 */
module.exports = function requestId(req, res, next) {
  const incoming = req.headers[HEADER_IN];
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;

  const id = (typeof candidate === 'string' && candidate.length > 0 && candidate.length <= MAX_LEN && SAFE_RE.test(candidate))
    ? candidate
    : crypto.randomUUID();

  req.requestId = id;
  res.setHeader(HEADER_OUT, id);
  next();
};

