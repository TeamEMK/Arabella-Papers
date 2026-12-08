const express = require('express');
const router = express.Router();
const db = require('../../config/db');
const { requireLogin } = require('../../middleware/auth');

// Same timezone fix as the staff activity screen, and the same reason: the
// connection is +05:30, but JSON turns a Date into UTC and the browser was
// reading that back as local time - a registration at 08:11 read as 02:41.
const IST = { timeZone: 'Asia/Kolkata', hour12: true };
function istText(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d) ? String(v) : d.toLocaleString('en-GB', IST);
}

// ══════════════════════════════════════════════════════
// WHAT A CLIENT DID, FROM THE OFFICE'S SIDE
//
// client_activity (written by the portal itself - see utils/clientActivity.js)
// says which door they opened and which design they looked at.
// pricing_quotes (source = 'public') says what they priced, and already
// existed before this screen did. Read together, the same way the staff
// screen joins activity_log and order_logs - one person, one timeline,
// rather than two tabs and a reason to open both.
//
// Reading only. The portal's own login writes client_activity; nothing
// here does.
// ══════════════════════════════════════════════════════

const MAX_ROWS = 500;

// Same gate as User Activity: a log of who a customer is and what they
// looked at is exactly the kind of thing not to hand out widely.
function allowed(user) {
  return (user.role || '') === 'SuperAdmin' || user.domain === 'Head';
}

// What the action codes read as on screen, in the office's own words -
// kept here rather than in the browser so a new action added to
// utils/clientActivity.js needs one line changed, not a second copy of
// this list shipped to the page.
const LABELS = {
  registered: 'Registered',
  sign_in: 'Signed in',
  password_reset: 'Reset their password',
  open_liners: 'Opened the liner book',
  view_liner: 'Looked at a liner',
  open_catalogue: 'Opened the design catalogue',
  view_catalogue_design: 'Looked at a design',
  catalogue_email: 'Emailed themselves designs',
  open_stock: 'Opened the paper stock list',
  open_quote: 'Opened the price calculator',
};

// GET /api/client-activity/people — who there is to look at.
router.get('/people', requireLogin, async (req, res) => {
  try {
    if (!allowed(req.session.user)) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }
    const [rows] = await db.query(
      `SELECT id, brand, email, name, company, verified_at, last_login_at, created_at
         FROM client_users ORDER BY created_at DESC`);
    res.json({
      success: true,
      data: rows.map(r => ({
        id: r.id, brand: r.brand, email: r.email, name: r.name, company: r.company,
        verified: !!r.verified_at,
        lastLogin: istText(r.last_login_at),
        registered: istText(r.created_at),
      })),
    });
  } catch (err) {
    console.error('Client activity people failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/client-activity?userId=
router.get('/', requireLogin, async (req, res) => {
  try {
    if (!allowed(req.session.user)) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    const userId = Number(req.query.userId || 0);
    if (!userId) return res.status(400).json({ success: false, error: 'Choose somebody first.' });

    const [[person]] = await db.query(
      `SELECT id, brand, email, name, company, verified_at, last_login_at, created_at
         FROM client_users WHERE id = ?`, [userId]);
    if (!person) return res.status(404).json({ success: false, error: 'No such client.' });

    // Keyed on email + brand, the same pair client_users itself is unique
    // on - an address that registered on both links is two people here,
    // the same as it is everywhere else in the portal.
    const [rows] = await db.query(
      `SELECT * FROM (
         SELECT a.action AS action, a.detail AS detail, a.created_at AS at
           FROM client_activity a
          WHERE a.email = ? AND a.brand = ?
         UNION ALL
         SELECT 'quote_saved' AS action,
                CONCAT('Total ', q.total, ' / Balance ', q.balance) AS detail,
                q.created_at AS at
           FROM pricing_quotes q
          WHERE q.customer_email = ? AND q.source = 'public'
            AND UPPER(q.brand) = UPPER(?)
       ) t
       ORDER BY t.at DESC
       LIMIT ${MAX_ROWS}`,
      [person.email, person.brand, person.email, person.brand === 'kpc' ? 'KPC' : 'ARA'],
    );

    const [[counts]] = await db.query(
      `SELECT
         (SELECT COUNT(*) FROM client_activity WHERE email = ? AND brand = ? AND action IN ('sign_in','registered')) AS signIns,
         (SELECT COUNT(*) FROM client_activity WHERE email = ? AND brand = ? AND action = 'view_liner') AS linersViewed,
         (SELECT COUNT(*) FROM client_activity WHERE email = ? AND brand = ? AND action = 'view_catalogue_design') AS designsViewed,
         (SELECT COUNT(*) FROM pricing_quotes WHERE customer_email = ? AND source = 'public' AND UPPER(brand) = UPPER(?)) AS quotes`,
      [person.email, person.brand, person.email, person.brand, person.email, person.brand,
        person.email, person.brand === 'kpc' ? 'KPC' : 'ARA'],
    );

    res.json({
      success: true,
      person: {
        id: person.id, brand: person.brand, email: person.email,
        name: person.name, company: person.company,
        verified: !!person.verified_at,
        registered: istText(person.created_at),
        lastLogin: istText(person.last_login_at),
      },
      summary: {
        signIns: counts.signIns,
        linersViewed: counts.linersViewed,
        designsViewed: counts.designsViewed,
        quotes: counts.quotes,
        capped: rows.length >= MAX_ROWS,
      },
      data: rows.map(r => ({
        Action: LABELS[r.action] || r.action,
        Detail: r.detail || '',
        At: istText(r.at),
      })),
    });
  } catch (err) {
    console.error('Client activity failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
