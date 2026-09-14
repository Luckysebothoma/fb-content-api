// PATCH-MARK:phase2-ingestroute:v1
'use strict';

const express = require('express');
const multer = require('multer');
const { query } = require('../db/pool');
const { ingestCsv } = require('../services/csvIngest');
const logger = require('../services/logger').child({ component: 'ingestRoute' });

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Number(process.env.CSV_UPLOAD_MAX_MB || 25) * 1024 * 1024 },
});

function truthy(v) {
  return v === 'true' || v === '1' || v === true;
}

// POST /v1/ingest/csv  (multipart/form-data, field name "file"; ?force=true bypasses file-hash dedup)
router.post('/csv', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Attach a CSV as multipart field "file"', requestId: req.requestId } });
    }
    logger.info('csv_upload_received', { requestId: req.requestId, filename: req.file.originalname, sizeBytes: req.file.size });

    const summary = await ingestCsv(req.file.buffer.toString('utf8'), req.file.originalname, {
      source: 'upload',
      force: truthy(req.query.force),
    });

    res.status(summary.dedup ? 200 : 201).json({ success: true, ...summary });
  } catch (err) {
    logger.error('csv_upload_failed', { requestId: req.requestId, err });
    next(err);
  }
});

// POST /v1/ingest/csv-raw  (text/csv body; ?force=true bypasses file-hash dedup)
router.post('/csv-raw', express.text({ type: '*/*', limit: '25mb' }), async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'string') {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Body must be raw CSV text', requestId: req.requestId } });
    }
    const filename = req.query.filename || 'raw-upload.csv';
    logger.info('csv_raw_received', { requestId: req.requestId, filename, sizeBytes: req.body.length });

    const summary = await ingestCsv(req.body, filename, {
      source: 'raw',
      force: truthy(req.query.force),
    });

    res.status(summary.dedup ? 200 : 201).json({ success: true, ...summary });
  } catch (err) {
    logger.error('csv_raw_failed', { requestId: req.requestId, err });
    next(err);
  }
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
  } catch (err) {
    logger.error('ingest_history_failed', { requestId: req.requestId, err });
    next(err);
  }
});

// GET /v1/ingest/files?limit=  — dedup ledger, useful for confirming a
// duplicate file was correctly skipped or forced.
router.get('/files', async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 20, 200);
    const result = await query(
      `SELECT id, filename, sha256, row_count, status, csv_import_id, processed_at
       FROM processed_files ORDER BY processed_at DESC LIMIT $1`,
      [limit]
    );
    res.json({ rows: result.rows });
  } catch (err) {
    logger.error('ingest_files_failed', { requestId: req.requestId, err });
    next(err);
  }
});

module.exports = router;

