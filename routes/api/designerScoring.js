const express = require('express');
const router = express.Router();
const db = require('../../config/db');
const { requireLogin } = require('../../middleware/auth');
const { deadlineFor } = require('../../utils/designTime');

// ══════════════════════════════════════════════════════
// HOW A DESIGNER IS DOING, FROM THE ORDERS THEY HAVE ALREADY TOUCHED.
//
// Nothing here is a new fact about an order - every number comes off columns
// the punch, the design stage and the client's approval already write. This
// only adds up what was already there, per designer, so the office can see
// at a glance who is fast, who gets sent back for modification, and who is
// carrying the most work.
//
// Reading only. Nothing on `orders` is touched from this screen.
// ══════════════════════════════════════════════════════

// Same gate as User Activity and Client Activity: a ranking of people's own
// work is not something to hand out widely.
function allowed(user) {
  return (user.role || '') === 'SuperAdmin' || user.domain === 'Head';
}

// An order answered this way is the client accepting the design without
// being sent back for a redo - the "first time right" half of quality.
const CLEAN_APPROVAL = 'Final Approval For Production';
// Answered at all, whether clean or not - the base a quality rate is taken
// out of. An order still with the client counts in nothing here yet.
const RESPONDED = [
  'Final Approval For Production', 'Modification Needed', 'Rejected',
  'Reorder', 'Reprint', 'Sample', 'Cancel Order',
];

// Not a person. The designer field is free text with a datalist, not a
// closed list, so it has picked up "Other" (a catch-all somebody typed
// instead of a name), "Local Order" (the walk-in dealer's own name, carried
// over onto this column on some rows) and "Cassie" (the overseas team as a
// whole, not an individual - see punchedBy in routes/api/orders.js). None
// of the three answer "who did the work", which is the only question this
// screen asks.
const NOT_A_DESIGNER = new Set(['other', 'local order', 'cassie']);

// GET /api/designer-scoring?from=&to=
router.get('/', requireLogin, async (req, res) => {
  try {
    if (!allowed(req.session.user)) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();
    const where = ['is_deleted = 0', "(IFNULL(india_designer,'') <> '' OR IFNULL(overseas_designer,'') <> '')"];
    const args = [];
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push('DATE(timestamp) >= ?'); args.push(from); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push('DATE(timestamp) <= ?'); args.push(to); }

    const [rows] = await db.query(
      `SELECT order_id, timestamp, actual_1, india_designer, overseas_designer,
              possible_design_time, no_of_design_revision, order_type,
              design_approval_status_from_client
         FROM orders
        WHERE ${where.join(' AND ')}`,
      args,
    );

    const byDesigner = new Map();
    const bucket = (name) => {
      if (!byDesigner.has(name)) {
        byDesigner.set(name, {
          designer: name, orders: 0, completed: 0, revisionsSum: 0, revisionsCounted: 0,
          onTime: 0, late: 0, rush: 0,
          clean: 0, responded: 0,
        });
      }
      return byDesigner.get(name);
    };

    for (const r of rows) {
      const name = (r.india_designer || r.overseas_designer || '').trim();
      if (!name || NOT_A_DESIGNER.has(name.toLowerCase())) continue;
      const b = bucket(name);
      b.orders += 1;
      if (r.order_type === 'RUSH Order') b.rush += 1;

      if (r.no_of_design_revision !== null && r.no_of_design_revision !== undefined) {
        b.revisionsSum += r.no_of_design_revision;
        b.revisionsCounted += 1;
      }

      if (r.actual_1) {
        b.completed += 1;
        const deadline = deadlineFor(r.timestamp, r.possible_design_time);
        if (deadline) {
          if (new Date(r.actual_1) <= deadline) b.onTime += 1;
          else b.late += 1;
        }
      }

      const status = String(r.design_approval_status_from_client || '').trim();
      if (RESPONDED.includes(status)) {
        b.responded += 1;
        if (status === CLEAN_APPROVAL) b.clean += 1;
      }
    }

    const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
    const data = [...byDesigner.values()].map(b => ({
      Designer: b.designer,
      Orders: b.orders,
      Rush_Orders: b.rush,
      Completed: b.completed,
      // null, not 0, where there is nothing to judge - a designer with no
      // order carrying a readable deadline has not been measured yet, which
      // is a different thing from being measured and found late every time.
      On_Time_Percent: pct(b.onTime, b.onTime + b.late),
      Judged_For_Turnaround: b.onTime + b.late,
      Avg_Revisions: b.revisionsCounted > 0
        ? Math.round((b.revisionsSum / b.revisionsCounted) * 10) / 10 : null,
      Clean_Approval_Percent: pct(b.clean, b.responded),
      Responded: b.responded,
    })).sort((a, b) => b.Orders - a.Orders);

    res.json({ success: true, data, from: from || null, to: to || null });
  } catch (err) {
    console.error('Designer scoring failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
