const express = require('express');
const path = require('path');
const router = express.Router();

router.get('/ui', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'ui.html'));
});
router.get('/ui/reports', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'reports.html'));
});

module.exports = router;
