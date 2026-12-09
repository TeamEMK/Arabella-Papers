const express = require('express');
const router = express.Router();
const multer = require('multer');
const db = require('../../config/db');
const { visibleOrders, refuseUnlessAllowed } = require('../../utils/orderAccess');
const { archiveThenDelete } = require('../../utils/archive');
// No uploadToDrive here any more. The design files do not come through this
// server at all - the browser puts them in Drive itself and sends back a
// token, which is the only thing a form is trusted to carry. See
// utils/uploadSession.js.
const { resolve: resolveUploads, resolveOne } = require('../../utils/uploadSession');
const { generateOrderId } = require('../../utils/idgen');
const { rootOrderId } = require('../../utils/remake');
const { notifyDesignerAssigned } = require('../../utils/notify');
const { logOrderUpdate, logOrderEvent } = require('../../utils/auditlog');
const pmsEngine = require('../../utils/pms/engine');
const { recordPunchedOrder } = require('../../utils/scot');
const urgency = require('../../utils/urgency');
const { requireLogin } = require('../../middleware/auth');
const vectorGate = require('../../utils/vectorGate');
// Dates are stored as IST wall-clock and read back through a +05:30
// connection. Vercel runs the server in UTC, so without naming the zone here
// every timestamp rendered 5:30 earlier than the sheet said.
// Every date the boards show goes through here. 12-hour because that is how
// the office says the time - "18:42" is a moment nobody reads aloud.
const IST = { timeZone: 'Asia/Kolkata', hour12: true };

// Multer: memory storage (files go to Drive)
// 4MB per file — Vercel rejects any request body over 4.5MB before it reaches
// this handler, so a larger limit here would only turn into an opaque 413.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 10 },
});

// Which orders this user may see - and now also which ones they may CHANGE.
// Both answers live in utils/orderAccess.js, because six routes in three
// files needed the same one and had none.

// ─────────────────────────────────────────────
// GET /api/orders — Orders Dashboard Data
// ─────────────────────────────────────────────
router.get('/', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    const mine = visibleOrders(user);
    const isAdmin = mine.isAdmin;

    // "Local Order" is a real dealer the shop still punches against, so this
    // list shows it. The working boards do not - see LOCAL_ORDER_OFF_BOARDS in
    // dashboards.js for why.
    //
    // A repeat is not on this list at all. It is a second run of an order that
    // was taken once, months ago - it was never punched, no dealer placed it,
    // and listing it here would count the same order twice in everything this
    // page feeds. Asked for by name: "it should appear with the same old
    // number in production not order dashboard". Production is where the work
    // is; the repeat is there.
    // How far back to go. Six months by default, because that is the work the
    // office is doing - the list held 9049 orders back to 2024 and every
    // screen-open dragged all of them across. Six months is 1975 of them.
    //
    // Nothing is hidden and nothing is deleted: `from=all` returns the lot,
    // and the screen asks for that whenever somebody picks an older range or
    // searches for something the six months do not hold.
    const from = String(req.query.from || '').trim();
    const wantsAll = from === 'all';
    let since = null;
    if (!wantsAll) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
        since = from;
      } else {
        const d = new Date();
        d.setMonth(d.getMonth() - 6);
        since = d.toISOString().slice(0, 10);
      }
    }

    // Named rather than SELECT *. The table carries 83 columns and this list
    // shows fourteen of them; the rest were being dragged out of the database
    // and thrown away in the mapping below - 19.9MB a screen-open where 3.6MB
    // would do, which is most of what the office pays Railway for.
    //
    // The last four are not printed. currentStage() reads them to work out the
    // Status column, and leaving them off is exactly how that column goes
    // blank: it is the one thing the mapping does not make obvious.
    let query = `
      SELECT order_id, timestamp, email_address, order_punched_by,
             dealer_name, client_name, dropship_address, possible_design_time,
             india_designer, overseas_designer, design_status, remarks,
             design_approval_status_from_client, status_4, actual_4,
             order_type, delivery_due_date
        FROM orders
       WHERE is_deleted = 0
         AND remake_of IS NULL
    `;
    const params = [];

    if (since) {
      query += ' AND DATE(timestamp) >= ?';
      params.push(since);
    }

    query += mine.where;
    params.push(...mine.params);

    query += ` ORDER BY id DESC`;

    const [rows] = await db.query(query, params);

    const data = rows.map(r => ({
      ID: r.order_id,
      Email: r.email_address,
      Order_punch_by: r.order_punched_by,
      Dealer_name: r.dealer_name,
      Client_name: r.client_name,
      Dropship_Address: r.dropship_address || '',
      Possible_design_time: r.possible_design_time,
      Designer: r.india_designer || r.overseas_designer || '',
      Status: currentStage(r),
      // The design status on its own. The column above has moved past it once
      // the client or dispatch have had their say, but whether a designer may
      // still edit the order is decided by this one.
      Design_Status: r.design_status || '',
      Timestamp: r.timestamp ? formatDate(r.timestamp) : '',
      Raw_Timestamp: r.timestamp,
      // The full row used to ride along on every order here. At 8000+ orders
      // that was 79% of an 11MB response, to fill a modal opened one order at
      // a time - it is fetched on demand now. Remarks stays because the edit
      // form needs it without a round trip.
      Remarks: r.remarks,
      // Urgent, and the day the client was promised it. Asked at the punch,
      // so this list holds it from the moment the order is taken - which is
      // the whole point of asking there rather than at the approval.
      Order_Type: r.order_type || '',
      Delivery_Due: urgency.day(r.delivery_due_date),
      // What the client has said about the design, if anything yet - the same
      // column Till Approval writes. Needed here so the dashboard can point
      // out a rush order still waiting on that answer, without a second
      // round trip for a column already on this row.
      Client_Status: r.design_approval_status_from_client || '',
    }));

    // The screen needs to know what it is holding, so it can tell the person
    // and go back for more when a search comes up empty.
    res.json({ success: true, data, from: since || 'all' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─────────────────────────────────────────────
// GET /api/orders/:id/details — one order's full row, for the View modal.
// Applies the same admin check the list did, so a non-admin still does not see
// the dealer's email.
// ─────────────────────────────────────────────
router.get('/:id/details', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    const mine = visibleOrders(user);

    const [rows] = await db.query(
      `SELECT * FROM orders WHERE order_id = ? AND is_deleted = 0${mine.where}`,
      [req.params.id, ...mine.params]
    );
    // Not yours reads the same as not there. Order ids run in sequence, so
    // saying "you may not see that one" would confirm it exists and who it
    // belongs to, which is most of what was being hidden.
    if (!rows.length) return res.status(404).json({ success: false, error: 'Order not found.' });

    const [addOns] = await db.query(
      'SELECT name, qty FROM order_add_ons WHERE order_id = ? ORDER BY name ASC',
      [req.params.id],
    );
    rows[0].add_ons_text = addOns.map(a => `${a.name} x ${a.qty}`).join(', ');

    res.json({ success: true, rowData: buildRowData(rows[0], mine.isAdmin) });
  } catch (err) {
    console.error('Order details failed:', err);
    res.status(500).json({ success: false, error: 'Server error.' });
  }
});

// ─────────────────────────────────────────────
// POST /api/orders — Submit New Order
// ─────────────────────────────────────────────
/**
 * The add-ons sent with a punch, checked before anything is written.
 *
 * Arrives as JSON because the form is multipart - files ride along with it -
 * and a repeated field would give the server no way to tell which quantity
 * belongs to which card.
 *
 * Returns { rows } or { error }. Every quantity has to be a whole number of at
 * least one: a card ordered zero times is a card nobody ordered, and letting
 * it through would put a line on the order that means nothing.
 */
function parseAddOns(raw) {
  if (!raw) return { rows: [] };
  let list;
  try { list = JSON.parse(raw); } catch (_) { return { error: 'Add-ons could not be read.' }; }
  if (!Array.isArray(list)) return { error: 'Add-ons could not be read.' };

  const rows = [];
  const seen = new Set();
  for (const item of list) {
    const name = String((item && item.name) || '').trim();
    if (!name) continue;
    const qty = Number(item.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      return { error: `Quantity for "${name}" must be 1 or more.` };
    }
    const key = name.toLowerCase();
    if (seen.has(key)) return { error: `"${name}" is listed twice.` };
    seen.add(key);
    rows.push({ name, qty });
  }
  return { rows };
}

/**
 * Urgent, as the punch form asks it: a plain yes or no, and on a yes the day
 * the client has been promised it.
 *
 * The yes becomes 'RUSH Order' in the same column the approval box writes,
 * which is the whole point - the red badge on the production board, the RUSH
 * filter on PMS Orders and the morning stage report all already read that
 * column, so an order punched urgent is urgent everywhere from the moment it
 * is taken.
 *
 * Returns { orderType, dueDate } or { error }. The date is checked here and
 * not only in the browser: the form is one way into this route and a request
 * is another.
 */
function parseUrgency(raw, rawDate) {
  const answer = String(raw || '').trim().toLowerCase();
  if (answer !== 'yes' && answer !== 'no') {
    return { error: 'Say whether this is a RUSH or a Normal order.' };
  }
  if (answer === 'no') return { orderType: 'Normal Order', dueDate: null };

  const date = String(rawDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z'))) {
    return { error: 'A RUSH order needs the date it must reach the client.' };
  }
  return { orderType: 'RUSH Order', dueDate: date };
}

router.post('/', requireLogin, upload.array('files', 10), async (req, res) => {
  try {
    const { email, punchedBy, dealer, client, remarks, designer, designTime, dropshipAddress } = req.body;

    const urgency = parseUrgency(req.body.urgent, req.body.deliveryDueDate);
    if (urgency.error) return res.status(400).json({ success: false, error: urgency.error });

    // The quantity and the add-on cards are not asked for here any more. At the
    // moment an order is taken the quantity is often not settled and the cards
    // are not decided - both are, by the designer, at proofing - so asking now
    // only recorded a guess that had to be corrected later. They are on the
    // Update Order Status box instead: see PUT /:id/status below.
    const orderId = await generateOrderId();

    // The files are already in Drive by the time this runs - the browser put
    // them there and sent the tickets. All that is left is to read the URLs
    // out of the tickets, which is the only place they are trusted from.
    let fileTokens = [];
    try { fileTokens = JSON.parse(req.body.fileTokens || '[]'); }
    catch (e) { fileTokens = []; }
    const uploaded = await resolveUploads(fileTokens, req.session.user.email || '');
    const fileLinks = uploaded.map(u => u.url);
    const finalLinks = fileLinks.length > 0 ? fileLinks.join('\n') : 'No Files';

    // Fetch dealer email
    const [dealers] = await db.query(
      'SELECT email FROM dealers WHERE LOWER(name) = LOWER(?)', [dealer]
    );
    const dealerEmail = dealers[0]?.email || '';

    // Assign designer columns
    const indiaDesigner = punchedBy === 'India Team' ? designer : null;
    const overseasDesigner = punchedBy === 'Cassie' ? designer : null;

    await db.query(`
      INSERT INTO orders
        (order_id, email_address, order_punched_by, dealer_name, dealer_email,
         client_name, dropship_address, india_designer, overseas_designer, possible_design_time,
         special_remarks, upload_design_file, design_status,
         order_type, delivery_due_date)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `, [
      orderId, email, punchedBy, dealer, dealerEmail,
      client, String(dropshipAddress || '').trim() || null, indiaDesigner, overseasDesigner, designTime,
      remarks, finalLinks, 'Fresh Design',
      urgency.orderType, urgency.dueDate
    ]);

    await logOrderEvent(orderId, 'Created', (dealer || '-') + ' / ' + (client || '-'), req.session.user);
    // Said separately in the log, because "who made this urgent and when"
    // is the question asked afterwards, and the Created line is already
    // carrying the dealer and the client.
    if (urgency.orderType === 'RUSH Order') {
      await logOrderEvent(orderId, 'Marked RUSH at punch',
        'Delivery to client by ' + urgency.dueDate, req.session.user);
    }

    // The calling sheet counts orders by the day they were punched, so this is
    // the moment it changes. Awaited for the same reason the designer's mail
    // below is - the container stops when the response goes out - and it can
    // only ever return, never throw, so a sheet nobody shared with us cannot
    // stop the office taking an order.
    await recordPunchedOrder(dealer);

    // Put the order on the step board. Awaited for the same reason, and like
    // the call above it can only return - an order must not fail to be taken
    // because the board could not be written. It does nothing at all until
    // pms_start_date is set, so this is inert on the day it ships.
    await pmsEngine.startOrder(orderId);

    // Let the designer know before we answer. On Vercel the container is
    // frozen the moment the response goes out, so anything left running after
    // res.json() would simply never be delivered.
    if (String(designer || '').trim()) {
      await notifyDesignerAssigned({
        orderId,
        designerName: designer,
        client,
        designTime,
        remarks,
        assignedBy: req.session.user && req.session.user.username,
      });
    }

    res.json({ success: true, orderId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─────────────────────────────────────────────
// PUT /api/orders/:id/status — Update Design Status
// ─────────────────────────────────────────────
router.put('/:id/status', requireLogin, upload.single('file'), async (req, res) => {
  try {
    // Yours, or you work the whole floor. No sections are passed here: the
    // Orders Dashboard is granted to nearly everybody, and what each person
    // is shown on it is their own orders - so the gate is ownership.
    // Without this, changing the number in the address let one designer
    // cancel another designer's order. Measured on a throwaway copy: 200.
    if (await refuseUnlessAllowed(req, res, req.params.id, [])) return;
    const { designStatus, remark, userEmail } = req.body;
    const orderId = req.params.id;

    const [rows] = await db.query('SELECT * FROM orders WHERE order_id = ?', [orderId]);
    if (!rows.length) return res.json({ success: false, error: 'Order not found' });

    // The same rule as Till Approval. This box is on the Orders Dashboard,
    // which is where most of the office works, and it had no check at all -
    // so Proofing Done went on perfectly happily with no artwork anywhere.
    //
    // The file on this route is the design proof, not the vector, so there is
    // nothing arriving here that can stand in for one.
    if (designStatus === 'Proofing Done') {
      const refuse = await vectorGate.blockProofing(orderId, false);
      if (refuse) return res.status(400).json({ success: false, error: refuse });
    }

    const order = rows[0];
    let fileUrl = null;
    const newRev = (order.no_of_design_revision || 0) + 1;

    const picked = await resolveOne(req.body.fileToken, req.session.user.email || '');
    if (picked) fileUrl = picked.url;

    // Every design status except Cancelled used to push the CLIENT's field
    // to "Proofing Done" as well - so picking "Fresh Design" quietly claimed
    // the client had a proof, with no artwork behind it. The gate above only
    // watches the Proofing Done button, and this was the way past it.
    //
    // Now that field is only written when the proof is really done and the
    // artwork exists. Otherwise it is left exactly as it was, rather than
    // being blanked: what the client last said is not this route's to erase.
    const updates = {
      design_status: designStatus,
      remarks: remark,
      actual_1: new Date(),
      doer_id: userEmail,
      no_of_design_revision: newRev,
    };
    if (designStatus === 'Cancelled') {
      updates.design_approval_status_from_client = '';
    } else if (designStatus === 'Proofing Done') {
      updates.design_approval_status_from_client = 'Proofing Done';
    }

    if (fileUrl) {
      if (newRev > 1) updates.revision_design_upload = fileUrl;
      else updates.upload_design = fileUrl;
    }

    // The quantity and the cards, settled by the time proofing is done. Both
    // optional: a designer who does not know yet leaves them, and what is
    // already on the order stays. Only a field that was actually sent is
    // written, so saving a status without touching them changes neither.
    if (req.body.orderQuantity !== undefined) {
      const raw = String(req.body.orderQuantity).trim();
      if (raw === '') {
        updates.order_quantity = null;
      } else {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) {
          return res.json({ success: false, error: 'Order Quantity must be 1 or more.' });
        }
        updates.order_quantity = n;
      }
    }

    let addOns = null;
    if (req.body.addOns !== undefined) {
      const parsed = parseAddOns(req.body.addOns);
      if (parsed.error) return res.json({ success: false, error: parsed.error });
      addOns = parsed.rows;
    }

    await logOrderUpdate(orderId, updates, req.session.user);

    const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    const values = [...Object.values(updates), orderId];

    await db.query(`UPDATE orders SET ${setClauses} WHERE order_id = ?`, values);

    // Replaced rather than added to: the box hands over the whole list every
    // time, so a card the designer took off has to come off the order too.
    if (addOns) {
      const [before] = await db.query(
        'SELECT name, qty FROM order_add_ons WHERE order_id = ? ORDER BY name', [orderId]);
      await db.query('DELETE FROM order_add_ons WHERE order_id = ?', [orderId]);
      if (addOns.length) {
        await db.query(
          `INSERT INTO order_add_ons (order_id, name, qty) VALUES ${addOns.map(() => '(?,?,?)').join(', ')}`,
          addOns.flatMap(a => [orderId, a.name, a.qty]),
        );
      }
      const was = before.map(a => `${a.name} x${a.qty}`).join(', ');
      const now = [...addOns].sort((a, b) => a.name.localeCompare(b.name))
        .map(a => `${a.name} x${a.qty}`).join(', ');
      if (was !== now) {
        await logOrderEvent(orderId, 'Add-ons', now || '(none)', req.session.user);
      }
    }

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─────────────────────────────────────────────
// PUT /api/orders/:id/edit — Edit Order Details
// ─────────────────────────────────────────────
router.put('/:id/edit', requireLogin, upload.single('file'), async (req, res) => {
  try {
    // The same gate as the status box above: this route rewrites the dealer,
    // the client and the remarks, and it answered 200 for an order belonging
    // to somebody else.
    if (await refuseUnlessAllowed(req, res, req.params.id, [])) return;
    const { dealerName, clientName, designerName, designTime, remark } = req.body;
    const orderId = req.params.id;

    const [rows] = await db.query('SELECT * FROM orders WHERE order_id = ?', [orderId]);
    if (!rows.length) return res.json({ success: false, error: 'Order not found' });

    const order = rows[0];
    const updates = {
      dealer_name: dealerName,
      client_name: clientName,
      possible_design_time: designTime,
      remarks: remark,
    };

    // THE ORDER CAN BE MADE A RUSH HERE TOO, which is what the office asked
    // for: the punch takes the answer, and then the client moves the date.
    // Checked with the punch's own rule, not a copy of it - a RUSH that
    // reaches the column without a date is what the boards cannot show.
    // Nothing is written when the box sent no answer, so the other
    // corrections on this form stay usable on an order punched before the
    // question existed.
    if (req.body.urgent !== undefined && String(req.body.urgent).trim() !== '') {
      const urgency = parseUrgency(req.body.urgent, req.body.deliveryDueDate);
      if (urgency.error) return res.status(400).json({ success: false, error: urgency.error });
      updates.order_type = urgency.orderType;
      // Null on a Normal: a date left behind would keep the order on the
      // RUSH countdowns after somebody had taken it off the list.
      updates.delivery_due_date = urgency.dueDate;
    }

    // The dropship address is often not known at punch time, so it is
    // editable from here - and from Till Approval, Production and Dispatch
    // below - rather than only on the punch form. Nothing is written when
    // the box sent no answer, same as the RUSH fields above.
    if (req.body.dropshipAddress !== undefined) {
      updates.dropship_address = String(req.body.dropshipAddress).trim() || null;
    }

    // Update designer in the correct column
    if (order.india_designer) updates.india_designer = designerName;
    else if (order.overseas_designer) updates.overseas_designer = designerName;
    else updates.india_designer = designerName;

    const picked = await resolveOne(req.body.fileToken, req.session.user.email || '');
    if (picked) updates.upload_design_file = picked.url;

    await logOrderUpdate(orderId, updates, req.session.user);

    const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    await db.query(`UPDATE orders SET ${setClauses} WHERE order_id = ?`, [...Object.values(updates), orderId]);

    // Only a genuine handover is worth a mail. Editing the dealer or the
    // remarks leaves the designer where they were, and they should not get a
    // "reassigned to you" notice for an order they already have.
    const previousDesigner = order.india_designer || order.overseas_designer || '';
    const isHandover = String(designerName || '').trim() &&
      String(designerName).trim().toLowerCase() !== String(previousDesigner).trim().toLowerCase();

    if (isHandover) {
      await notifyDesignerAssigned({
        orderId,
        designerName,
        client: clientName,
        designTime,
        remarks: remark,
        assignedBy: req.session.user && req.session.user.username,
        isReassignment: true,
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─────────────────────────────────────────────
// DELETE /api/orders/:id — Hard Delete
// ─────────────────────────────────────────────
router.delete('/:id', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    if (user.role !== 'SuperAdmin') {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }
    await logOrderEvent(req.params.id, 'Deleted', '', user);
    // The whole row is copied into deleted_records first. A punched order is
    // the one record in here nobody can reconstruct from memory - 130
    // columns, months of dates - and this button removes it for good.
    // utils/archive.js says why it is allowed to stop the delete.
    await archiveThenDelete('order_add_ons', 'order_id = ?', [req.params.id], req,
      'add-ons of a deleted order');
    await archiveThenDelete('orders', 'order_id = ?', [req.params.id], req,
      'order deleted by SuperAdmin');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─────────────────────────────────────────────
// POST /api/orders/bulk-status — Bulk Update Status
// ─────────────────────────────────────────────
router.post('/bulk-status', requireLogin, async (req, res) => {
  try {
    const { updates } = req.body; // [{id, status, remark, userEmail}]
    if (!Array.isArray(updates)) return res.json({ success: false, error: 'Invalid data' });

    // Fifty orders at once is the easiest way round a rule that only guards
    // the single box, so it is refused here the same way - by name, since
    // there is nowhere to attach a file in a bulk update.
    const refuse = await vectorGate.blockProofingMany(
      updates.filter(u => u.status === 'Proofing Done').map(u => u.id));
    if (refuse) return res.status(400).json({ success: false, error: refuse });

    let count = 0;
    for (const u of updates) {
      const [rows] = await db.query('SELECT no_of_design_revision FROM orders WHERE order_id = ?', [u.id]);
      if (!rows.length) continue;

      const newRev = (rows[0].no_of_design_revision || 0) + 1;

      // Same rule as the single box: the client's field is only written when
      // the proof is really done, or when the order is cancelled. Anything
      // else leaves it as it was rather than claiming a proof nobody made.
      const touchClient = u.status === 'Cancelled' || u.status === 'Proofing Done';
      const clientStatus = u.status === 'Cancelled' ? '' : 'Proofing Done';

      await logOrderUpdate(u.id, Object.assign({
        design_status: u.status,
        remarks: u.remark,
        no_of_design_revision: newRev,
      }, touchClient ? { design_approval_status_from_client: clientStatus } : {}),
      req.session.user);

      await db.query(`
        UPDATE orders SET
          design_status = ?,
          remarks = ?,
          actual_1 = NOW(),
          doer_id = ?,
          no_of_design_revision = ?,
          design_approval_status_from_client =
            CASE WHEN ? THEN ? ELSE design_approval_status_from_client END
        WHERE order_id = ?
      `, [u.status, u.remark, u.userEmail, newRev, touchClient ? 1 : 0, clientStatus, u.id]);

      count++;
    }
    res.json({ success: true, count });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
// Where the order has actually got to.
//
// Three teams write three different columns - the designer sets design_status,
// Till Approval sets the client's answer, Dispatch sets its own - and the
// Orders board showed only the first. An order that had been printed, packed
// and couriered still read "Proofing Done" there, because nothing after the
// design stage touches that column. So report the furthest point reached.
function currentStage(r) {
  const design = (r.design_status || '').trim();
  const client = (r.design_approval_status_from_client || '').trim();
  const dispatch = (r.status_4 || '').trim();

  // A cancelled or rejected order is finished wherever it happened, and that
  // is the answer whatever else was recorded afterwards.
  const ended = design + ' ' + client;
  if (/reject/i.test(ended)) return 'Rejected';
  if (/cancel/i.test(ended)) return 'Cancelled';

  // "Ready" is the dispatch desk's word for not gone yet; say so plainly.
  if (dispatch) return /^ready$/i.test(dispatch) ? 'Ready for Dispatch' : dispatch;
  if (r.actual_4) return 'Dispatched';

  if (client) return client;
  return design || 'Fresh Design';
}

function formatDate(d) {
  if (!d) return '';
  const dt = new Date(d);
  return dt.toLocaleDateString('en-GB', IST);
}

function buildRowData(r, isAdmin) {
  const data = {
    'Order ID': rootOrderId(r.order_id),
    'Timestamp': r.timestamp ? new Date(r.timestamp).toLocaleString('en-GB', IST) : '',
    'Email address': r.email_address,
    'Order Punched by': r.order_punched_by,
    'Name of Dealer': r.dealer_name,
    'Client Name': r.client_name,
    'Dropship Address': r.dropship_address || '',
    'India Designer': r.india_designer || '',
    'Overseas Designer': r.overseas_designer || '',
    'Possible Design Time': r.possible_design_time,
    'Order Quantity': r.order_quantity == null ? '' : r.order_quantity,
    // Filled in by the details route, which has to fetch them separately -
    // they live on their own table, one row per card.
    'Add Ons': r.add_ons_text || '',
    'Special Remarks/E-mail Subject Line': r.special_remarks,
    'Upload the one Design file': r.upload_design_file,
    'Design Status': r.design_status,
    'No of Design Revision.': r.no_of_design_revision,
    'Upload Design': r.upload_design,
    'Revision Design Upload': r.revision_design_upload,
    'Approved Design': r.approved_design,
    'Remarks': r.remarks,
    'Actual_1': r.actual_1 ? new Date(r.actual_1).toLocaleString('en-GB', IST) : '',
    'Design Approval Status From Client': r.design_approval_status_from_client,
    'Actual_2': r.actual_2 ? new Date(r.actual_2).toLocaleString('en-GB', IST) : '',
    'Guest Name': r.guest_name,
    'Paper Cutting': r.paper_cutting,
    'Dye Status': r.dye_status,
    'Block Status': r.block_status,
    'Printing': r.printing,
    'Deckled/Beveled/Painted Edges': r.edges,
    'Laser Cutting': r.laser_cutting,
    'Output': r.output,
    'Card Assembly': r.card_assembly,
    'Remark': r.remark,
    'Reason For Delay': r.reason_for_delay,
    'Status_4': r.status_4,
    'Courier': r.courier,
    'UPS DHL Fedex Tracking Number': r.ups_dhl_fedex_tracking_number,
    'Actual_4': r.actual_4 ? new Date(r.actual_4).toLocaleString('en-GB', IST) : '',
    'Invoice Number': r.invoice_number,
    'Invoice Amount': r.invoice_amount,
    'Number of Boxes': r.number_of_boxes,
    'Weight': r.weight,
    'Volumetric Weigh': r.volumetric_weight,
  };

  if (isAdmin) {
    data['Dealer E-Mail'] = r.dealer_email;
  }

  return data;
}

module.exports = router;
// The Report tab names an order's stage the same way this list does.
module.exports.currentStage = currentStage;
