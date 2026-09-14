// PATCH-MARK:phase2-errorhandler:v1
'use strict';

const logger = require('../services/logger').child({ component: 'errorHandler' });

const NODE_ENV = process.env.NODE_ENV || 'development';

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err.status || 500;
  const requestId = req.requestId;

  // Single point of logging for unhandled route errors — avoids the same
  // error being logged once per layer (route try/catch + here).
  logger.error('http_error', {
    requestId,
    method: req.method,
    path: req.path,
    status,
    err,
  });

  const body = {
    success: false,
    error: {
      code: err.code || (status === 400 ? 'INVALID_REQUEST' : status === 404 ? 'NOT_FOUND' : 'UNKNOWN_ERROR'),
      message: err.message || 'Unexpected error',
      retryable: status >= 500,
      requestId,
    },
  };

  // Stack traces are useful in development but must never reach clients
  // in production.
  if (NODE_ENV !== 'production' && err.stack) {
    body.error.stack = err.stack.split('\n');
  }

  res.status(status).json(body);
}

module.exports = { errorHandler };

