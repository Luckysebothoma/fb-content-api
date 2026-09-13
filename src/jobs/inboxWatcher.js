const fs = require('fs');
const path = require('path');
const { ingestCsvFile } = require('../services/csvIngest');

const INBOX_DIR = process.env.INBOX_DIR || '/app/inbox';
const POLL_MS = parseInt(process.env.INBOX_POLL_MS || '30000', 10);

function startInboxWatcher() {
  const processedDir = path.join(INBOX_DIR, 'processed');
  const failedDir = path.join(INBOX_DIR, 'failed');
  fs.mkdirSync(processedDir, { recursive: true });
  fs.mkdirSync(failedDir, { recursive: true });

  setInterval(async () => {
    let files = [];
    try {
      files = fs.readdirSync(INBOX_DIR).filter(f => f.toLowerCase().endsWith('.csv'));
    } catch (e) {
      return;
    }
    for (const f of files) {
      const fullPath = path.join(INBOX_DIR, f);
      try {
        await ingestCsvFile(fullPath, { source: 'inbox', force: false });
        fs.renameSync(fullPath, path.join(processedDir, f));
      } catch (e) {
        console.error(`[inboxWatcher] failed on ${f}:`, e.message);
        fs.renameSync(fullPath, path.join(failedDir, f));
      }
    }
  }, POLL_MS);

  console.log(`[inboxWatcher] watching ${INBOX_DIR} every ${POLL_MS}ms`);
}

module.exports = { startInboxWatcher };
