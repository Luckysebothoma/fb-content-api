// PATCH-MARK:phase2-app:v1
'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');

const logger = require('./services/logger');
const requestId = require('./middleware/requestId');
const systemRoutes = require('./routes/system');
const ingestRoutes = require('./routes/ingest');
const postsRoutes = require('./routes/posts');
const reportsRoutes = require('./routes/reports');
const enhanceRoutes = require('./routes/enhance');
const chatRoutes = require('./routes/chat');
const uiRoutes = require('./routes/ui');
const { router: metricsRouter } = require('./routes/metrics');
const reportsTopWorst = require('./routes/reports_top_worst');
const { errorHandler } = require('./middleware/errorHandler');

const app = express();

app.use(helmet());
app.use(cors());
app.use(compression());
app.use(requestId);

// Structured, machine-readable request log for every response (production
// and development alike). Development additionally gets morgan's
// human-readable line for local convenience.
app.use((req, res, next) => {
  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    logger.info('http_request', {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
    });
  });
  next();
});

if (process.env.NODE_ENV !== 'production') {
  app.use(morgan('dev'));
}

app.use(express.json({ limit: '2mb' }));

app.use('/', systemRoutes);
app.use('/v1/ingest', ingestRoutes);
app.use('/v1/posts', postsRoutes);
app.use('/v1/reports', reportsRoutes);
app.use('/v1/enhance', enhanceRoutes);
app.use('/v1/chat', chatRoutes);
app.use('/metrics', metricsRouter);
app.use('/v1/reports', reportsTopWorst);
app.use('/', uiRoutes);

app.get('/', (req, res) => res.redirect('/ui'));

app.use((req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}`, requestId: req.requestId },
  });
});

app.use(errorHandler);

module.exports = app;

