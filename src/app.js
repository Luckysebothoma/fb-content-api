const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');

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
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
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
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` } });
});

app.use(errorHandler);

module.exports = app;
