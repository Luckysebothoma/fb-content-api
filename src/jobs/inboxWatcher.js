// PATCH-MARK:phase2-inboxwatcher:v1
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { ingestCsvFile } = require('../services/csvIngest');
const logger = require('../services/logger').child({ component: 'inboxWatcher' });

const INBOX_DIR = path.resolve(process.env.INBOX_DIR || '/app/inbox');
const POLL_MS = parseInt(process.env.INBOX_POLL_MS || '30000', 10);
const STABLE_CHECKS = parseInt(process.env.INBOX_STABLE_CHECKS || '2', 10);
const STABLE_DELAY_MS = parseInt(process.env.INBOX_STABLE_DELAY_MS || '1000', 10);

let timer = null;
let ticking = false;
let stopped = true;
const inFlight = new Set();

function isWithinInbox(fullPath) {
  const resolved = path.resolve(fullPath);
  return resolved === INBOX_DIR || resolved.startsWith(INBOX_DIR + path.sep);
}

function isCandidateFile(name) {
  const lower = name.toLowerCase();
  if (!lower.endsWith('.csv')) return false;
  if (name.startsWith('.')) return false; // dotfiles / editor swap artifacts
  if (lower.endsWith('.tmp') || lower.endsWith('.part') || lower.endsWith('.crdownload')) return false;
  return true;
}

/** Waits until a file's size stops changing across STABLE_CHECKS reads, to avoid ingesting a partially-written upload. */
async function isStable(fullPath) {
  try {
    let prevSize = (await fsp.stat(fullPath)).size;
    if (prevSize === 0) return false;
    for (let i = 0; i < STABLE_CHECKS; i++) {
      await new Promise((resolve) => setTimeout(resolve, STABLE_DELAY_MS));
      const cur = (await fsp.stat(fullPath)).size;
      if (cur !== prevSize) return false;
      prevSize = cur;
    }
    return true;
  } catch (err) {
    return false; // file disappeared or is inaccessible mid-check
  }
}

async function processOne(name, processedDir, failedDir) {
  const fullPath = path.join(INBOX_DIR, name);

  if (!isWithinInbox(fullPath)) {
    logger.warn('inbox_unsafe_path_skipped', { file: name });
    return;
  }
  if (inFlight.has(fullPath)) return; // already being handled by a previous tick that's still running

  inFlight.add(fullPath);
  const startedAt = Date.now();

  try {
    let stat;
    try {
      stat = await fsp.stat(fullPath);
    } catch (_) {
      return; // moved/removed between readdir and stat — nothing to do
    }
    if (stat.size === 0) {
      logger.warn('csv_zero_byte_skipped', { file: name });
      return;
    }

    const stable = await isStable(fullPath);
    if (!stable) {
      logger.debug('csv_not_stable_yet', { file: name });
      return; // will be retried on the next tick
    }

    logger.info('csv_detected', { file: name, sizeBytes: stat.size, path: fullPath });
    logger.info('csv_ingestion_started', { file: name, source: 'inbox' });

    const summary = await ingestCsvFile(fullPath, { source: 'inbox', force: false });
    const durationMs = Date.now() - startedAt;

    if (summary.dedup) {
      logger.info('csv_ingestion_skipped_duplicate', { file: name, sha256: summary.sha256, durationMs });
    } else {
      logger.info('csv_ingestion_completed', {
        file: name,
        rowsParsed: summary.rowCount,
        rowsInserted: summary.inserted,
        rowsUpdated: summary.updated,
        rowsSkipped: summary.skipped,
        durationMs,
      });
    }

    await fsp.rename(fullPath, path.join(processedDir, name));
    logger.info('csv_file_moved', { file: name, to: 'processed' });
  } catch (err) {
    logger.error('csv_ingestion_failed', { file: name, durationMs: Date.now() - startedAt, err });
    try {
      await fsp.rename(fullPath, path.join(failedDir, name));
      logger.info('csv_file_moved', { file: name, to: 'failed' });
    } catch (moveErr) {
      logger.error('csv_move_failed', { file: name, err: moveErr });
    }
  } finally {
    inFlight.delete(fullPath);
  }
}

async function tick() {
  if (ticking || stopped) return;
  ticking = true;
  try {
    const processedDir = path.join(INBOX_DIR, 'processed');
    const failedDir = path.join(INBOX_DIR, 'failed');
    await fsp.mkdir(processedDir, { recursive: true });
    await fsp.mkdir(failedDir, { recursive: true });

    let entries;
    try {
      entries = await fsp.readdir(INBOX_DIR, { withFileTypes: true });
    } catch (err) {
      logger.warn('inbox_scan_failed', { err });
      return;
    }

    const files = entries
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .filter(isCandidateFile);

    for (const name of files) {
      await processOne(name, processedDir, failedDir);
    }
  } finally {
    ticking = false;
  }
}

function startInboxWatcher() {
  if (timer) {
    logger.warn('inbox_watcher_already_running');
    return;
  }
  stopped = false;
  fs.mkdirSync(path.join(INBOX_DIR, 'processed'), { recursive: true });
  fs.mkdirSync(path.join(INBOX_DIR, 'failed'), { recursive: true });

  timer = setInterval(() => {
    tick().catch((err) => logger.error('inbox_tick_error', { err }));
  }, POLL_MS);

  logger.info('inbox_watcher_started', { dir: INBOX_DIR, pollMs: POLL_MS });
}

function stopInboxWatcher() {
  stopped = true;
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  logger.info('inbox_watcher_stopped');
}

module.exports = { startInboxWatcher, stopInboxWatcher };

