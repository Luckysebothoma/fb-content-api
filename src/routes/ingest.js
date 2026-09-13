const express = require('express');
const multer = require('multer');
const { ingestCsv } = require('../services/csvIngest');

const router = express.Router();
const { query } = require('../db/pool');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Number(process.env.CSV_UPLOAD_MAX_MB || 25) * 1024 * 1024 },
});

// POST /v1/ingest/csv  (multipart/form-data, field name "file")
router.post('/csv', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Attach a CSV as multipart field "file"' } });
    }
    console.log(`[ingest] received  ( bytes) via upload`);
    const summary = await ingestCsv(req.file.buffer.toString('utf8'), req.file.originalname);
    console.log(`[ingest]  done: inserted= updated= skipped=`);
    res.status(201).json({ success: true, ...summary });
  } catch (err) { console.error('[ingest] failed:', err.message); next(err); }
});

// POST /v1/ingest/csv-raw  (text/csv body, for scripts/cron pulling from elsewhere)
router.post('/csv-raw', express.text({ type: '*/*', limit: '25mb' }), async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'string') {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Body must be raw CSV text' } });
    }
    const summary = await ingestCsv(req.body, req.query.filename || 'raw-upload.csv');
    res.status(201).json({ success: true, ...summary });
  } catch (err) { console.error('[ingest] failed:', err.message); next(err); }
});


// GET /v1/ingest/history?limit=
router.get('/history', async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 20, 200);
    const result = await query(
      `SELECT id, filename, row_count, inserted_count, updated_count, skipped_count, imported_at
       FROM csv_imports ORDER BY imported_at DESC LIMIT $1`,
      [limit]
    );
    res.json({ rows: result.rows });
  } catch (err) { console.error('[ingest] failed:', err.message); next(err); }
});

module.exports = router;
