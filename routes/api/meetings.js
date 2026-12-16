const express = require('express');
const router = express.Router();
const db = require('../../config/db');
const { requireRole } = require('../../middleware/auth');
const { logMeetingUpdate, logMeetingEvent } = require('../../utils/meetingLog');
const { US_STATES, DEFAULT_STATE } = require('../../utils/usStates');

// SuperAdmin only, on every route — the tab itself is hidden from anyone
// else (utils/nav.js), and this is what stops the API being opened directly.
router.use(requireRole('SuperAdmin'));

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATE_SET = new Set(US_STATES);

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

  if (body.state !== undefined || !partial) {
    const s = String(body.state || DEFAULT_STATE).trim();
    if (!STATE_SET.has(s)) return { error: 'Choose a valid state.' };
    row.state = s;
  }

  if (body.meeting_date !== undefined || !partial) {
    const d = String(body.meeting_date || '').trim();
    if (!DATE_RE.test(d)) return { error: 'Pick a valid meeting date.' };
    row.meeting_date = d;
  }

  if (body.duration_minutes !== undefined || !partial) {
    const n = Number(body.duration_minutes);
    if (!Number.isInteger(n) || n < 0) return { error: 'Enter how many minutes the meeting ran.' };
    row.duration_minutes = n;
  }

  if (body.remark !== undefined) row.remark = String(body.remark || '').trim();
  else if (!partial) row.remark = '';

  return { row };
}

// GET /api/meetings — the list, newest entry first.
router.get('/', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT m.*, u.username AS created_by_name
         FROM meetings m
         LEFT JOIN users u ON u.id = m.created_by
        WHERE m.is_deleted = 0
        ORDER BY m.entry_date DESC, m.id DESC`,
    );
    res.json({ success: true, data: rows, states: US_STATES, defaultState: DEFAULT_STATE });
  } catch (err) {
    console.error('Meeting list failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/meetings/:id/history — every edit made to this row.
router.get('/:id/history', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT * FROM meeting_logs WHERE meeting_id = ? ORDER BY changed_at DESC, id DESC`,
      [req.params.id],
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('Meeting history failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/meetings — add a meeting. entry_date is the server's own clock,
// not anything the form sends.
router.post('/', async (req, res) => {
  try {
    const { row, error } = cleanBody(req.body);
    if (error) return res.status(400).json({ success: false, error });

    const [r] = await db.query(
      `INSERT INTO meetings (dealer_name, company_name, state, meeting_date, duration_minutes, entry_date, remark, created_by)
       VALUES (?, ?, ?, ?, ?, CURDATE(), ?, ?)`,
      [row.dealer_name, row.company_name, row.state, row.meeting_date, row.duration_minutes, row.remark, req.session.user.id],
    );
    await logMeetingEvent(r.insertId, 'Created', '', req.session.user);
    res.json({ success: true, id: r.insertId });
  } catch (err) {
    console.error('Meeting create failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/meetings/:id — edit. Whatever is not in the body is left alone.
// entry_date is never accepted here.
router.put('/:id', async (req, res) => {
  try {
    const [[existing]] = await db.query(
      'SELECT id FROM meetings WHERE id = ? AND is_deleted = 0', [req.params.id],
    );
    if (!existing) return res.status(404).json({ success: false, error: 'Meeting not found.' });

    const { row, error } = cleanBody(req.body, { partial: true });
    if (error) return res.status(400).json({ success: false, error });

    const cols = Object.keys(row);
    if (!cols.length) return res.json({ success: true });

    await logMeetingUpdate(req.params.id, row, req.session.user);
    await db.query(
      `UPDATE meetings SET ${cols.map(c => '`' + c + '` = ?').join(', ')}
        WHERE id = ? AND is_deleted = 0`,
      [...cols.map(c => row[c]), req.params.id],
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Meeting update failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
