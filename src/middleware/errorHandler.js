// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', err);
  res.status(status).json({
    success: false,
    error: {
      code: err.code || (status === 400 ? 'INVALID_REQUEST' : 'UNKNOWN_ERROR'),
      message: err.message || 'Unexpected error',
      retryable: status >= 500,
    },
  });
}

module.exports = { errorHandler };
