const express = require('express');
const router = express.Router();
const db = require('../../config/db');
const { requireRole } = require('../../middleware/auth');
const { logKitUpdate, logKitEvent } = require('../../utils/sampleKitLog');

// SuperAdmin only, on every route — the tab itself is hidden from anyone
// else (utils/nav.js), and this is what stops the API being opened directly.
router.use(requireRole('SuperAdmin'));

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function cleanBody(body, { partial } = {}) {
  const row = {};

  const need = (key, label) => {
    const v = body[key];
    if (v === undefined) {
      if (partial) return;
      return { error: `${label} is required.` };
    }
    const s = String(v).trim();
    if (!s) return { error: `${label} is required.` };
    row[key] = s;
  };

  let err = need('dealer_name', 'Dealer name'); if (err) return err;
  err = need('company_name', 'Company name'); if (err) return err;

  if (body.sent_date !== undefined || !partial) {
    const d = String(body.sent_date || '').trim();
    if (!DATE_RE.test(d)) return { error: 'Pick a valid date sent.' };
    row.sent_date = d;
  }

  if (body.remark !== undefined) row.remark = String(body.remark || '').trim();
  else if (!partial) row.remark = '';

  return { row };
}

// GET /api/sample-kits — the list, newest entry first.
router.get('/', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT sk.*, u.username AS created_by_name
         FROM sample_kits sk
         LEFT JOIN users u ON u.id = sk.created_by
        WHERE sk.is_deleted = 0
        ORDER BY sk.entry_date DESC, sk.id DESC`,
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('Sample kit list failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/sample-kits/:id/history — every edit made to this row.
router.get('/:id/history', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT * FROM sample_kit_logs WHERE kit_id = ? ORDER BY changed_at DESC, id DESC`,
      [req.params.id],
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('Sample kit history failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sample-kits — add a kit sent out. entry_date is the server's own
// clock, not anything the form sends.
router.post('/', async (req, res) => {
  try {
    const { row, error } = cleanBody(req.body);
    if (error) return res.status(400).json({ success: false, error });

    const [r] = await db.query(
      `INSERT INTO sample_kits (dealer_name, company_name, sent_date, entry_date, remark, created_by)
       VALUES (?, ?, ?, CURDATE(), ?, ?)`,
      [row.dealer_name, row.company_name, row.sent_date, row.remark, req.session.user.id],
    );
    await logKitEvent(r.insertId, 'Created', '', req.session.user);
    res.json({ success: true, id: r.insertId });
  } catch (err) {
    console.error('Sample kit create failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/sample-kits/:id — edit. Whatever is not in the body is left alone.
// entry_date is never accepted here.
router.put('/:id', async (req, res) => {
  try {
    const [[existing]] = await db.query(
      'SELECT id FROM sample_kits WHERE id = ? AND is_deleted = 0', [req.params.id],
    );
    if (!existing) return res.status(404).json({ success: false, error: 'Kit not found.' });

    const { row, error } = cleanBody(req.body, { partial: true });
    if (error) return res.status(400).json({ success: false, error });

    const cols = Object.keys(row);
    if (!cols.length) return res.json({ success: true });

    await logKitUpdate(req.params.id, row, req.session.user);
    await db.query(
      `UPDATE sample_kits SET ${cols.map(c => '`' + c + '` = ?').join(', ')}
        WHERE id = ? AND is_deleted = 0`,
      [...cols.map(c => row[c]), req.params.id],
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Sample kit update failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
