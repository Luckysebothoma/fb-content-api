require('dotenv').config();
console.log('[startup] booting fb-content-intel-api...');
const app = require('./app');
const { ensureSchema } = require('./db/ensureSchema');
const { registerJobs } = require('./jobs/scheduler');
const { startInboxWatcher } = require('./jobs/inboxWatcher');

const PORT = process.env.PORT || 4500;

app.listen(PORT, () => {
  console.log('[startup] http listening, checking dependencies...');
  console.log(`[server] fb-content-intel-api listening on :${PORT}`);
  registerJobs();
  ensureSchema().catch((e) => console.error('[schema] unexpected error', e));
  console.log('[startup] jobs + inbox watcher + schema check kicked off (non-blocking).');
  startInboxWatcher();
});
