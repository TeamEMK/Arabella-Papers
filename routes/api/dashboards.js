const express = require('express');
const router = express.Router();
const multer = require('multer');
const db = require('../../config/db');
const { refuseUnlessAllowed } = require('../../utils/orderAccess');
// The boards whose View button asks for a whole order.
const VIEW_BOARDS = ['productionBD', 'oldProduction', 'dispatchBD',
  'oldDispatch', 'tillApproval'];
const { archiveThenDelete } = require('../../utils/archive');
const { startResumableUpload, claimUpload, vectorFolder } = require('../../utils/drive');
const { resolveOne } = require('../../utils/uploadSession');
const crypto = require('crypto');
const { ARTWORK, MAX_VECTOR_BYTES } = require('../../utils/uploadTypes');
const { logOrderUpdate, logOrderEvent, logApproval } = require('../../utils/auditlog');
const { notifyClientDispatched } = require('../../utils/notify');
// A Re-print or a Re-order on an order that has already gone out opens a new
// entry instead of writing over the old one. Every route that sets an approval
// asks this first, and does what it always did when it comes back empty.
const { raiseRemake, rootOrderId } = require('../../utils/remake');
// The three fault labels, from the page that owns them.
const { FAULTS } = require('./corrections');
const urgency = require('../../utils/urgency');
const { requireLogin } = require('../../middleware/auth');
const vectorGate = require('../../utils/vectorGate');
// Which orders are production's work - the SQL behind both production boards.
// It lives in its own file because the morning stage mail has to ask exactly
// the same question, and a second copy of it would quietly start answering
// differently. See utils/productionBoard.js.
const {
  LOCAL_ORDER_OFF_BOARDS, PRODUCTION_ARCHIVE_FROM, LAST_WORKED_ON, PRODUCTION_DATE,
  LEFT_FOR_DISPATCH, REACHED_PRODUCTION, DEAD_ORDER, PRODUCTION_QUEUE_WHERE,
  ON_PRODUCTION_BOARD,
} = require('../../utils/productionBoard');
// The board a request is asking for is the same thing the side panel decides
// whether to show - role rule plus whatever was granted on the Access Control
// page. Asking the role string here instead is what made a granted tab open
// onto an empty board.
const { canSee } = require('../../utils/access');
const { currentStage } = require('./orders');
// Dates are stored as IST wall-clock and read back through a +05:30
// connection. Vercel runs the server in UTC, so without naming the zone here
// every timestamp rendered 5:30 earlier than the sheet said.
// Every date the boards show goes through here. 12-hour because that is how
// the office says the time - "18:42" is a moment nobody reads aloud.
const IST = { timeZone: 'Asia/Kolkata', hour12: true };

// 4MB cap — Vercel rejects request bodies over 4.5MB before they reach here.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

// ═══════════════════════════════════════════════
// TILL APPROVAL DASHBOARD
// ═══════════════════════════════════════════════

// GET /api/dashboards/till-approval
// "Local Order" is walk-in work the shop handles itself. It is punched, so it
// belongs on the Orders Dashboard, but nobody designs, prints or couriers it
// through this system - and at 3571 rows it buried the boards that do track
// work and padded every total on Analytics. So it is listed, not queued.

// What makes an order production's work, leaving aside whether it has already
// gone to Dispatch. The queue, the till-count and the dispatch revert all need
// to ask that same question, so they ask it in one place.
// The floor works on this month. Everything the queue was still carrying from
// before August - 2584 orders, most of them from 2025 - is work nobody is going
// to pick up again, but it cannot simply be dropped either, so it moves to the
// Backup Production board where it can still be found and finished.
//
// A fixed date rather than a rolling window: the split has to mean the same
// thing tomorrow as it did today, or an order quietly changes boards overnight.

// When anybody last did something to this order: the client approval, or any
// production stage being set. An order taken in June that somebody worked on
// today is today's work and belongs on the live board, without having to be
// carried over from the archive by hand.
//
// GREATEST returns NULL if any argument is NULL, so every one carries a floor.

// Which side of the cutoff an order falls on. Not the date the board prints -
// that is when the order reached production and never moves - but the last
// time it was touched, so working on an old order brings it back on its own.

// Has this order left for Dispatch? status_4 is what the Send to Dispatch
// button sets, but almost none of the history carries it - those rows came in
// from the sheet with a dispatch date and nothing else. Both boards test this
// one expression, the production side negated, so an order cannot sit on both.

// Handed to Dispatch but not actually gone. "Ready" says so outright, whatever
// date the row carries - a few were saved while still Ready and picked up one
// they never earned. A blank status is the older imported work, which did go
// out; those rows carry the date and nothing else, so the date is the proof.
const AWAITING_DISPATCH = `(
  LOWER(IFNULL(status_4, '')) LIKE '%ready%'
  OR (IFNULL(status_4, '') = '' AND actual_4 IS NULL)
)`;

// Which of the two production boards an order belongs on. The cutoff date
// decides unless someone has pinned it, and a pin has to work both ways: an
// August order nobody will finish belongs on the old board, and a July one
// being picked up again belongs on the live queue. The two branches are exact
// complements, so an order is always on one board and never on both.

// Has this order reached the floor? Either the client has signed it off, or
// somebody has already started a stage on it - the office records approvals
// late, and stock in the building counts whatever the column says.

// Client approvals that take an order which has already gone out back to the
// floor. The first three say "make it again" outright.
//
// The fourth is the ordinary approval, and it is here because approving an
// order that shipped weeks ago is the client asking for it afresh. K-159343
// went out on 01/09 and was approved for production again on 10/09; it stayed
// on the dispatch board marked Dispatched, and nobody on the floor was ever
// told to make it. Nothing happens to an order that has not been dispatched
// yet, which is almost every order this status is ever given to.
// SPLIT_STATUSES in utils/remake.js is this same list, and the two have to
// stay identical: an approval that moves an order off the dispatch board but
// opens no entry for the new run is the hole that lost K-159295's September.
const SEND_BACK_STATUSES = ['Reprint', 'Reorder', 'Sample', 'Final Approval For Production'];

// Of those, the three that mean the job is to be MADE AGAIN rather than simply
// made. The floor has to start from the beginning on these, so the production
// stages go back to how a fresh order carries them.
//
// "Final Approval For Production" is deliberately not here. It is the ordinary
// approval, given to orders that are part way through the floor every day of
// the week, and resetting on it would wipe real work.
// Reprint and Reorder only reach here on an order that never went out. Once
// one has been dispatched they open a new entry instead - see utils/remake.js
// - and the finished run is left exactly as it was.
const REMAKE_STATUSES = ['Reprint', 'Reorder', 'Sample'];

// What a production stage says before anybody has touched it. Taken from the
// update box on the production board - every dropdown there opens on Pending,
// and Printing Type opens on nothing at all.
const PRODUCTION_DEFAULTS = {
  guest_name: 'Pending',
  paper_cutting: 'Pending',
  dye_status: 'Pending',
  block_status: 'Pending',
  printing: 'Pending',
  printing_type: null,
  edges: 'Pending',
  laser_cutting: 'Pending',
  output: 'Pending',
  card_assembly: 'Pending',
  // The old run's hold-up, which has nothing to say about the new one.
  reason_for_delay: null,
};

// The stamps behind those stages. They have to go with them: the production
// date a board prints is the latest of these, so a stage left stamped August
// would keep a re-order made today looking like August's work.
//
// The production remark is left alone on purpose. It is the one free-text note
// on the stage box and it as often carries something still true of the job
// - the paper, what the client asked for - as something about the finished run.
const PRODUCTION_STAMPS = [
  'guest_name_actual_time', 'paper_cutting_actual_time',
  'dye_status_actual_time', 'no_die_actual_time', 'die_not_received_actual_time',
  'die_cutting_done_actual_time', 'die_sent_actual_time',
  'block_status_actual_time', 'no_block_actual_time', 'block_not_received_actual_time',
  'block_printed_actual_time', 'block_sent_actual_time',
  'printing_actual_time', 'edges_actual_time',
  'no_laser_cutting_actual_time', 'done_laser_cutting_actual_time',
  'pending_laser_cutting_actual_time',
  'no_output_actual_time', 'output_done_actual_time', 'output_pending_actual_time',
  'card_assembly_actual_time', 'reason_for_delay_actual_time',
];

/**
 * The production stages put back to where a fresh order carries them.
 *
 * Asked for by the floor: a re-order arriving with last time's stages still
 * marked Done has nothing left to tick, so the work looks finished before it
 * has started and there is nowhere to record the new run.
 *
 * Every column here is in the change log's field list, so what it overwrites
 * is written down one line per stage before it goes.
 */
function productionResetColumns(status) {
  if (!REMAKE_STATUSES.includes(String(status || '').trim())) return null;
  const cols = { ...PRODUCTION_DEFAULTS };
  for (const stamp of PRODUCTION_STAMPS) cols[stamp] = null;
  return cols;
}

// An order nobody is going to make: cancelled, or rejected by the client.

// Where the dispatch board splits. Same day as the production one, but kept
// separate: there is no reason the two have to move together.
const DISPATCH_ARCHIVE_FROM = '2026-08-01';

// Which dispatch board an order belongs on. Anything still to send stays on
// the live one however old it is - it is outstanding work, not history - and
// so does anything marked gone without a date, which would otherwise fall off
// both. The two branches are exact complements.
const ON_DISPATCH_BOARD = (archive) => archive
  ? `IF(dispatch_board IS NULL,
        (NOT ${AWAITING_DISPATCH} AND actual_4 IS NOT NULL AND DATE(actual_4) < ?),
        dispatch_board = 'old')`
  : `IF(dispatch_board IS NULL,
        (${AWAITING_DISPATCH} OR actual_4 IS NULL OR DATE(actual_4) >= ?),
        dispatch_board = 'current')`;


/**
 * The dispatch columns to clear when an approval sends an order back.
 *
 * Clearing them is what moves it: the production board asks for orders that
 * have not left for dispatch, so an order with those columns blank is in the
 * queue again. The delivery that already happened stays in the change log, and
 * the courier and docket stay on the row until a new parcel overwrites them.
 *
 * Returns null when there is nothing to move - the status is not one of these,
 * or the order never went out in the first place. Three routes set an approval
 * and all three ask this, or the board an order lands on would depend on which
 * screen it was approved from.
 */
async function sendBackColumns(orderId, status) {
  if (!SEND_BACK_STATUSES.includes(String(status || '').trim())) return null;
  const [[before]] = await db.query(
    'SELECT status_4, actual_4, production_board FROM orders WHERE order_id = ? LIMIT 1',
    [orderId],
  );
  if (!before) return null;

  const cols = {};

  // Gone out already: clear what Dispatch wrote and it is back in the queue.
  if (before.status_4 || before.actual_4) {
    cols.status_4 = null;
    cols.actual_4 = null;
    cols.dispatch_ready_at = null;
    cols.dispatch_board = null;
  }

  // Or never dispatched, just given up on and pushed to Backup Production.
  // That pin overrides the cutoff date, so an order carrying it stays on the
  // backup board however recently it was worked on - K-159181 was re-ordered
  // on 15/09 and was still sitting where Ranjan had filed it on 31/08, with
  // nobody on the live board ever seeing it. Clearing the pin puts the cutoff
  // date back in charge, and the approval just made is today.
  if (before.production_board === 'old') cols.production_board = null;

  return Object.keys(cols).length ? cols : null;
}

/** Where the order was sitting, for the line the change log keeps. */
function whereFrom(back) {
  const parts = [];
  if ('status_4' in back) parts.push('after dispatch');
  if ('production_board' in back) parts.push('from Backup Production');
  return parts.join(' and ');
}

router.get('/till-approval', requireLogin, async (req, res) => {
  try {
    if (!(await canSee(req.session.user, 'tillApproval'))) {
      return res.json({ success: true, data: [] });
    }

    // Six months by default, the same window the Orders list opens on and for
    // the same reason. `from=all` returns everything, which the screen asks
    // for when somebody picks an older range or searches past the window.
    const fromQ = String(req.query.from || '').trim();
    let since = null;
    if (fromQ !== 'all') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(fromQ)) {
        since = fromQ;
      } else {
        const d = new Date();
        d.setMonth(d.getMonth() - 6);
        since = d.toISOString().slice(0, 10);
      }
    }

    // Named rather than SELECT *: the table has 83 columns and this board maps
    // thirteen. production_board is one of them and is easy to miss - it is
    // read once, at the bottom, to say whether the order is parked on Backup
    // Production, and nothing above hints that the query needs it.
    const [rows] = await db.query(`
      SELECT order_id, timestamp, actual_1, actual_4,
             india_designer, overseas_designer, dealer_name, client_name,
             dropship_address, process_file_printed,
             design_approval_status_from_client, remarks, remake_of,
             status_4, production_board, order_type, dispatch_days,
             delivery_due_date
      FROM orders
      WHERE is_deleted = 0
        AND ${LOCAL_ORDER_OFF_BOARDS}
        AND no_of_design_revision IS NOT NULL
        AND no_of_design_revision > 0
        AND (
          LOWER(design_status) LIKE '%proofing%' OR
          LOWER(design_status) LIKE '%approved%' OR
          (design_approval_status_from_client IS NOT NULL AND design_approval_status_from_client != '')
        )
        ${since ? 'AND DATE(timestamp) >= ?' : ''}
      ORDER BY id DESC
    `, since ? [since] : []);

    const data = rows.map(r => ({
      ID: r.order_id,
      Display_ID: rootOrderId(r.order_id),
      Timestamp: r.timestamp ? new Date(r.timestamp).toLocaleString('en-GB', IST) : '',
      Actual_1: r.actual_1 ? new Date(r.actual_1).toLocaleString('en-GB', IST) : '',
      Actual: r.actual_1 ? new Date(r.actual_1).toLocaleString('en-GB', IST) : '',
      Designer: r.india_designer || r.overseas_designer || '',
      Dealer_name: r.dealer_name,
      Client_name: r.client_name,
      Dropship_Address: r.dropship_address || '',
      Process_File_Printed: !!r.process_file_printed,
      Design_Approval_Status_From_Client: r.design_approval_status_from_client || '',
      // What is already written against this order. The box saves this column
      // on every approval, so it has to open holding what is there - see
      // ta_openEdit for what happened when it did not.
      Remarks: r.remarks || '',
      Remake_Of: r.remake_of || '',
      // Not drawn on this board - they are columns on Production. They come
      // back so the approval box can open showing what was answered last time
      // instead of asking again from blank.
      Order_Type: r.order_type || '',
      Dispatch_Days: r.dispatch_days === null || r.dispatch_days === undefined ? '' : r.dispatch_days,
      // The day the CLIENT was promised it, taken at the punch. Sent as a
      // plain YYYY-MM-DD and not as a formatted date, because the browser
      // counts the days left from it - see utils/urgency.js.
      Delivery_Due: urgency.day(r.delivery_due_date),
      // Where this one is sitting now. The approval box uses both to say what
      // saving will do, since an approval here moves the order off whichever
      // board it is on and that is not visible from this screen.
      Dispatched: !!(r.status_4 || r.actual_4),
      Dispatch_Date: r.actual_4 ? new Date(r.actual_4).toLocaleDateString('en-GB', IST) : '',
      On_Backup_Production: r.production_board === 'old',
      // rowData ab on-demand aata hai (GET /api/dashboards/order-details/:id)
    }));

    res.json({ success: true, data, from: since || 'all' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// How urgent a run is. Two answers and no third: a free-text column would be
// 'rush', 'RUSH', 'Rush order' and 'urgent' within a month, and nothing could
// be counted off it afterwards.
const ORDER_TYPES = ['RUSH Order', 'Normal Order'];

const DAY_MS = 86400000;

/** The day something happened, in IST, as YYYY-MM-DD. */
function istDay(when) {
  return new Date(when).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);
}

/**
 * The day an order was promised for, and how far past it we are.
 *
 * Counted from the day it reached production - the approval date, which is the
 * one the board prints - because that is when the clock the office set actually
 * started. Older rows carry no approval date, so they fall back to the punch
 * date the same way every other figure on the board does.
 *
 * Whole IST days, not hours. An approval at five in the afternoon plus three
 * days is a date, not a time of day, and the floor should not find a job going
 * red at teatime because of when somebody clicked Save.
 *
 * The promised day itself is not late: five days to dispatch means the fifth
 * day is still theirs, so lateness begins the day after.
 *
 * null when no days were given. That is most of the board and always will be -
 * the field is optional - and those orders are left to the rules that were
 * there before this.
 */
function dispatchLine(row) {
  const raw = row.dispatch_days;
  if (raw === null || raw === undefined || raw === '') return null;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 0) return null;
  const started = row.actual_2 || row.timestamp;
  if (!started) return null;

  const due = addDays(istDay(started), days);
  const late = daysBetween(due, istDay(Date.now()));
  return { due, days, late: late > 0 ? late : 0 };
}

/**
 * What the approval box asks beside a final approval, as columns.
 *
 * Only on Final Approval For Production. The box asks on that status alone, so
 * nothing else may write these - otherwise a Proofing Done saved later would
 * come through with both blank and wipe what the final approval set.
 *
 * The days are optional and a blank is a real answer: 'not settled yet', which
 * has to be writable once a number has been put in and taken back out. Zero is
 * not that - a job due in no days is a job due today - so an empty box clears
 * the column rather than storing 0.
 */
function orderTypeColumns(status, body) {
  if (String(status || '').trim() !== 'Final Approval For Production') return null;
  const cols = {};
  // RUSH OR NORMAL, AND THE CLIENT'S DATE, ARE NOT TAKEN HERE.
  //
  // They are answered on the punch form, which is where the order is taken
  // and where the server refuses a rush with no date. This route used to
  // accept both, and it accepted them loosely: a RUSH with an unparseable
  // date wrote the type and set the date to NULL, which is exactly the row
  // the punch form exists to prevent. Removing the fields from the screen
  // would have left that door open to any older tab still posting them, so
  // the route stops reading them too.
  //
  // The days for dispatch stay: they are a production number, not a promise
  // to the client, and this is the first moment there is a run to count.
  if (body.dispatchDays !== undefined) {
    const n = parseInt(body.dispatchDays, 10);
    cols.dispatch_days = Number.isInteger(n) && n >= 0 ? n : null;
  }
  return Object.keys(cols).length ? cols : null;
}

// GET /api/dashboards/till-approval/:id/vectors — every version, newest first.
//
// Asked for when the approval modal opens, so the Proofing Done option knows
// whether it may be chosen. It returns the whole list rather than a count
// because the same answer is what "go back to version 7" will need.
router.get('/till-approval/:id/vectors', requireLogin, async (req, res) => {
  try {
    if (await refuseUnlessAllowed(req, res, req.params.id, ['tillApproval'])) return;
    const [rows] = await db.query(
      `SELECT version, file_url, file_name, uploaded_by,
              DATE_FORMAT(uploaded_at, '%d %b %Y %h:%i %p') AS uploaded_at
         FROM order_vector_files
        WHERE order_id = ?
        ORDER BY version DESC`,
      [req.params.id],
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('Vector list failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════
// THE VECTOR FILE GOES STRAIGHT TO DRIVE
//
// Two short calls around an upload that does not come through this server at
// all - see utils/drive.js for why it cannot. The first opens the upload and
// hands the browser somewhere to send the bytes; the second takes delivery
// once they have arrived.
//
// Everything that decides whether this is allowed happens in the first call,
// while there is still nothing uploaded to argue about: who is asking, which
// order, what the file is called, how big it says it is.
// ═══════════════════════════════════════════════

const extensionOf = (name) => {
  const m = /\.[A-Za-z0-9]+$/.exec(String(name || '').trim());
  return m ? m[0].toLowerCase() : '';
};

// POST /api/dashboards/till-approval/:id/vector-session
router.post('/till-approval/:id/vector-session', requireLogin, express.json(), async (req, res) => {
  try {
    // A ticket to upload artwork onto an order.
    if (await refuseUnlessAllowed(req, res, req.params.id, ['tillApproval'])) return;
    const orderId = req.params.id;
    const fileName = String((req.body && req.body.fileName) || '').trim().slice(0, 255);
    const mimeType = String((req.body && req.body.mimeType) || '').trim().slice(0, 150);
    const size = Number((req.body && req.body.size) || 0);

    if (!fileName) return res.status(400).json({ success: false, error: 'No file was chosen.' });

    // The picker's `accept` is a hint and nothing more, so the list is
    // enforced here, where it cannot be clicked past.
    if (!ARTWORK.includes(extensionOf(fileName))) {
      return res.status(400).json({
        success: false,
        error: 'The vector file has to be one of: ' + ARTWORK.join(', ') + '.',
      });
    }
    if (!Number.isFinite(size) || size <= 0) {
      return res.status(400).json({ success: false, error: 'That file appears to be empty.' });
    }
    if (size > MAX_VECTOR_BYTES) {
      return res.status(400).json({
        success: false,
        error: 'That file is ' + (size / 1048576).toFixed(0) + ' MB. The limit is '
          + (MAX_VECTOR_BYTES / 1048576) + ' MB.',
      });
    }

    const [[order]] = await db.query(
      'SELECT order_id FROM orders WHERE order_id = ? AND is_deleted = 0 LIMIT 1', [orderId]);
    if (!order) return res.status(404).json({ success: false, error: 'No order with that number.' });

    // Google decides from this which page may upload to the address it gives
    // back. Taken from the request rather than configured, so a preview
    // deployment works without anybody remembering to add its name.
    const origin = req.headers.origin
      || (req.headers.host ? (req.protocol === 'http' ? 'http://' : 'https://') + req.headers.host : '');

    // Named, not defaulted. Artwork and proofs live in different folders and
    // the difference used to be invisible from outside this call.
    const { sessionUrl, driveName } = await startResumableUpload({
      fileName, mimeType, size, origin, folderId: vectorFolder(),
    });

    const token = crypto.randomBytes(24).toString('hex');
    await db.query(
      `INSERT INTO vector_upload_tickets (token, order_id, drive_name, file_name, requested_by)
       VALUES (?,?,?,?,?)`,
      [token, order.order_id, driveName, fileName, req.session.user.email || ''],
    );

    res.json({ success: true, token, sessionUrl });
  } catch (err) {
    console.error('Vector upload session failed:', err);
    res.status(500).json({ success: false, error: 'Could not start the upload: ' + err.message });
  }
});

// POST /api/dashboards/till-approval/:id/vector-claim
router.post('/till-approval/:id/vector-claim', requireLogin, express.json(), async (req, res) => {
  try {
    // Attaching that artwork to the order.
    if (await refuseUnlessAllowed(req, res, req.params.id, ['tillApproval'])) return;
    const orderId = req.params.id;
    const token = String((req.body && req.body.token) || '').trim();
    const fileId = String((req.body && req.body.fileId) || '').trim();
    if (!token || !fileId) {
      return res.status(400).json({ success: false, error: 'That upload cannot be matched to an order.' });
    }

    // Spent on the way in, not on the way out: two claims racing on one
    // ticket both read "unused" if the reading and the marking are apart, and
    // the order ends up with the same artwork filed as two versions.
    const [spend] = await db.query(
      `UPDATE vector_upload_tickets SET used_at = NOW()
        WHERE token = ? AND order_id = ? AND used_at IS NULL`,
      [token, orderId],
    );
    if (!spend.affectedRows) {
      return res.status(400).json({ success: false, error: 'That upload has already been filed.' });
    }
    const [[ticket]] = await db.query(
      'SELECT drive_name, file_name, requested_by FROM vector_upload_tickets WHERE token = ?', [token]);

    let file;
    try {
      file = await claimUpload(fileId, ticket.drive_name, vectorFolder());
    } catch (err) {
      // Nothing was filed, so the ticket goes back rather than being burnt on
      // a failure that was not the designer's doing.
      await db.query('UPDATE vector_upload_tickets SET used_at = NULL WHERE token = ?', [token]);
      throw err;
    }

    const [[last]] = await db.query(
      'SELECT IFNULL(MAX(version), 0) AS v FROM order_vector_files WHERE order_id = ?', [orderId]);
    const version = last.v + 1;
    await db.query(
      `INSERT INTO order_vector_files (order_id, version, file_url, file_name, uploaded_by)
       VALUES (?,?,?,?,?)`,
      [orderId, version, file.url, ticket.file_name.slice(0, 255),
       req.session.user.email || ticket.requested_by],
    );
    await logOrderEvent(orderId, 'Vector file',
      'v' + version + ' — ' + ticket.file_name, req.session.user).catch(() => {});

    res.json({ success: true, version, url: file.url, name: ticket.file_name });
  } catch (err) {
    console.error('Vector claim failed:', err);
    res.status(500).json({ success: false, error: 'The upload finished but could not be filed: ' + err.message });
  }
});

// PUT /api/dashboards/till-approval/:id
router.put('/till-approval/:id',
  requireLogin,
  // Nothing comes through here now. The vector file goes browser-to-Drive
  // through the two routes above, and so does the approval upload - an .ai
  // handed in as a final approval is the same sixty megabytes it was when it
  // was handed in as artwork, and this box used to stop it at four.
  //
  // multer stays only to read the ordinary form fields out of the multipart
  // body; there is no file left for it to hold.
  upload.fields([{ name: 'file', maxCount: 1 }]),
  async (req, res) => {
  try {
    // The approval status and the remark, on any order id typed into the
    // address. 200, measured.
    if (await refuseUnlessAllowed(req, res, req.params.id, ['tillApproval'])) return;
    const { approvalStatus, remark, userEmail } = req.body;
    const orderId = req.params.id;

    // Proofing Done cannot be claimed before the artwork exists. The rule
    // lives in utils/vectorGate.js because four routes can write this status
    // and only this one used to check.
    //
    // Nothing is "arriving with" this save any more - the screen files the
    // artwork first and only then saves the status - so this asks the plain
    // question: is there a vector file on this order or not.
    if (approvalStatus === 'Proofing Done') {
      const refuse = await vectorGate.blockProofing(orderId, false);
      if (refuse) return res.status(400).json({ success: false, error: refuse });
    }

    // Already in Drive; the form carries the ticket, never the URL.
    const approvalUpload = await resolveOne(req.body.fileToken, req.session.user.email || '');
    const fileUrl = approvalUpload ? approvalUpload.url : null;

    // Made again, and the last one has already gone out: that is a new job on
    // a new row. The order in front of us is left exactly as it was - its
    // dates, its stages, the parcel that went - and the reason typed in the
    // box belongs to the new entry, not over whatever the designer wrote here.
    // The repeat gets them too: how urgent THIS run is was just answered, and
    // the entry being opened is the run it was answered about.
    const orderType = orderTypeColumns(approvalStatus, req.body);
    const remake = await raiseRemake(orderId, approvalStatus, {
      remark, fileUrl, user: req.session.user, userEmail, extra: orderType,
    });
    if (remake) return res.json({ success: true, remake });

    // One moment, used for the column and for the history row, so the two can
    // never sit a second apart and read as different events.
    const approvedAt = new Date();
    const updates = {
      design_approval_status_from_client: approvalStatus,
      actual_2: approvedAt,
      approval_updated_by: userEmail,
      remarks: remark,
    };

    // Editable from here too, whether or not it was given at punch - see the
    // punch form's own field for why it is optional there. Left out entirely
    // when the box sends no answer, same as the RUSH fields above.
    if (req.body.dropshipAddress !== undefined) {
      updates.dropship_address = String(req.body.dropshipAddress).trim() || null;
    }

    // The office's own checklist box - always sent, checked or not, so
    // unticking it on a later save actually clears it rather than leaving
    // whatever was last saved untouched.
    if (req.body.processFilePrinted !== undefined) {
      updates.process_file_printed = req.body.processFilePrinted === '1' ? 1 : 0;
    }

    if (fileUrl) updates.approved_design = fileUrl;
    if (orderType) Object.assign(updates, orderType);
    if (approvalStatus === 'Rejected') updates.design_status = 'Rejected';

    // An approval on an order that has already gone out is a new job on an old
    // row: it has to leave Dispatch and go back to the floor, or it sits on the
    // dispatch board marked Dispatched while somebody is expected to make it
    // again.
    const back = await sendBackColumns(orderId, approvalStatus);
    const sentBack = !!back;
    if (back) Object.assign(updates, back);

    // Made again means made from the beginning: last time's stages go back to
    // Pending so the floor has somewhere to record the new run.
    const reset = productionResetColumns(approvalStatus);
    if (reset) Object.assign(updates, reset);

    await logOrderUpdate(orderId, updates, req.session.user || userEmail);
    if (sentBack) {
      await logOrderEvent(
        orderId,
        'Back to Production',
        `Marked ${approvalStatus} ${whereFrom(back)}`,
        req.session.user || userEmail
      );
    }
    if (reset) {
      await logOrderEvent(
        orderId,
        'Production reset',
        `Stages back to Pending for the ${approvalStatus}`,
        req.session.user || userEmail
      );
    }

    const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    await db.query(`UPDATE orders SET ${setClauses} WHERE order_id = ?`, [...Object.values(updates), orderId]);

    // The round the client just answered, kept whatever they answer next.
    await logApproval(orderId, approvalStatus, approvedAt, req.session.user || userEmail);

    res.json({ success: true, sentBack, reset: !!reset });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/dashboards/till-approval/bulk
router.post('/till-approval/bulk', requireLogin, async (req, res) => {
  try {
    const { updates } = req.body;
    if (!Array.isArray(updates)) return res.json({ success: false, error: 'Invalid data' });

    // The same rule the single box enforces, or this is simply the way round
    // it: tick fifty orders, choose Proofing Done, and every one of them gets
    // the status without any artwork existing.
    const refuse = await vectorGate.blockProofingMany(
      updates.filter(u => u.status === 'Proofing Done').map(u => u.id));
    if (refuse) return res.status(400).json({ success: false, error: refuse });

    let count = 0;
    let sentBack = 0;
    const remade = [];
    for (const u of updates) {
      // Same rule as the single box: a repeat of an order that has been sent
      // opens its own entry, and this one is left alone.
      const remake = await raiseRemake(u.id, u.status, {
        remark: u.remark, user: req.session.user, userEmail: u.userEmail,
      });
      if (remake) { remade.push(remake); count++; continue; }

      await logOrderUpdate(u.id, {
        design_approval_status_from_client: u.status,
        remarks: u.remark,
      }, req.session.user || u.userEmail);

      // Same rule as the single update and through the same helper: approving
      // an order that has already gone out sends it back to the floor, or it
      // sits on Dispatch marked Dispatched with somebody waiting to make it.
      const back = await sendBackColumns(u.id, u.status);
      const reset = productionResetColumns(u.status);
      const approvedAt = new Date();

      // Built from the helpers' own keys rather than spelled out again, so the
      // three approval routes cannot drift apart over what a remake changes.
      // Placeholders, not literal NULLs: a reset writes 'Pending', not a blank.
      const extra = { ...(back || {}), ...(reset || {}) };
      const extraCols = Object.keys(extra);
      if (reset) await logOrderUpdate(u.id, reset, req.session.user || u.userEmail);

      await db.query(`
        UPDATE orders SET
          design_approval_status_from_client = ?,
          remarks = ?,
          actual_2 = ?,
          approval_updated_by = ?
          ${extraCols.map(k => `, ${k} = ?`).join('')}
        WHERE order_id = ?
      `, [u.status, u.remark, approvedAt, u.userEmail,
          ...extraCols.map(k => extra[k]), u.id]);

      if (back) {
        await logOrderEvent(
          u.id,
          'Back to Production',
          `Marked ${u.status} ${whereFrom(back)}`,
          req.session.user || u.userEmail,
        );
        sentBack++;
      }
      if (reset) {
        await logOrderEvent(
          u.id,
          'Production reset',
          `Stages back to Pending for the ${u.status}`,
          req.session.user || u.userEmail,
        );
      }
      await logApproval(u.id, u.status, approvedAt, req.session.user || u.userEmail);
      count++;
    }
    res.json({ success: true, count, sentBack, remade });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════
// PRODUCTION DASHBOARD
// ═══════════════════════════════════════════════

// GET /api/dashboards/production
router.get('/production', requireLogin, async (req, res) => {
  try {
    if (!(await canSee(req.session.user, 'productionBD'))) {
      return res.json({ success: true, data: [] });
    }

    // An order the client has not signed off is not production's work yet:
    // "Proofing Done" means it is sitting with the client, and a blank means
    // it has not even been sent - an order punched an hour ago, design still
    // to do. Neither belongs on the floor's queue.
    //
    // The exception is the whole argument. The office records the approval
    // late if at all, and 1296 orders sit at "Proofing Done" with paper cut,
    // printing or assembly done. Excluding on the approval alone would take
    // those off the board while the stock is in the building, which is what
    // the team objected to the first time this gate went on. So an order the
    // floor has already started stays, whatever the approval column says.
    // ?scope=old is the Backup Production board. It is a record rather than a
    // queue: everything that reached production before the cutoff, dispatched
    // orders included, because the question it answers is "what did we have",
    // not "what is left to do". The live board drops an order the moment it
    // goes to Dispatch, which is why only that side tests for it.
    const archive = req.query.scope === 'old';

    const [rows] = await db.query(`
      SELECT order_id, timestamp, actual_2, remake_of,
             dealer_name, client_name, dropship_address, india_designer, overseas_designer,
             design_approval_status_from_client, status_4,
             order_type, dispatch_days, delivery_due_date,
             guest_name, paper_cutting, dye_status, block_status,
             printing, printing_type, edges, laser_cutting, output,
             card_assembly, remark, reason_for_delay
      FROM orders
      WHERE ${PRODUCTION_QUEUE_WHERE}
        ${archive ? '' : `AND NOT ${LEFT_FOR_DISPATCH}`}
        AND ${ON_PRODUCTION_BOARD(archive)}
      -- Newest into production first. That is the approval date, not the
      -- punch date: an order approved this morning may have been taken a
      -- month ago, and the floor wants it at the top of their queue today.
      ORDER BY COALESCE(actual_2, timestamp) DESC, id DESC
    `, [PRODUCTION_ARCHIVE_FROM]);

    // When each repeat's previous run was approved and sent, in one query.
    // A repeat prints the same number as the run it came from, so without this
    // there is nothing on the row to say when it was last made - and that is
    // the first thing the floor asks.
    const prevRuns = new Map();
    const parents = [...new Set(rows.map(r => r.remake_of).filter(Boolean))];
    if (parents.length) {
      const [prev] = await db.query(
        `SELECT order_id, actual_2, actual_4 FROM orders
          WHERE order_id IN (${parents.map(() => '?').join(', ')})`,
        parents,
      );
      for (const p of prev) prevRuns.set(p.order_id, p);
    }

    // One query for the whole board rather than one per row.
    const approvalsByOrder = new Map();
    if (rows.length) {
      const ids = rows.map(r => r.order_id);
      const [appr] = await db.query(
        `SELECT order_id, status, approved_at FROM order_approvals
          WHERE order_id IN (${ids.map(() => '?').join(', ')})
          ORDER BY approved_at ASC`,
        ids,
      );
      for (const a of appr) {
        const list = approvalsByOrder.get(a.order_id) || [];
        list.push(a);
        approvalsByOrder.set(a.order_id, list);
      }
    }

    const data = rows.map(r => {
      const prev = prevRuns.get(r.remake_of);
      const line = dispatchLine(r);
      return {
      // The row's own key, which every button on the board sends back.
      ID: r.order_id,
      // And the number to print. A repeat carries the number of the job, not
      // a new one of its own: that is what the dealer, the invoice and the
      // floor all call it. -R1 is the database's business, not theirs.
      Display_ID: rootOrderId(r.order_id),
      Timestamp: r.timestamp ? new Date(r.timestamp).toLocaleString('en-GB', IST) : '',
      Actual_Date: r.actual_2 ? new Date(r.actual_2).toLocaleString('en-GB', IST) : '',
      // When the run before this one was approved and when it went out.
      Previous_Run: prev ? {
        approved: prev.actual_2 ? new Date(prev.actual_2).toLocaleDateString('en-GB', IST) : '',
        dispatched: prev.actual_4 ? new Date(prev.actual_4).toLocaleDateString('en-GB', IST) : '',
      } : null,
      // Every round the client answered, oldest first. An order approved as a
      // Sample in July and for production in September belongs on both days,
      // and one column could only ever show the second.
      Approvals: (approvalsByOrder.get(r.order_id) || []).map(a => ({
        status: a.status,
        at: new Date(a.approved_at).toLocaleString('en-GB', IST),
        day: new Date(a.approved_at).toLocaleDateString('en-GB'),
      })),
      // The date this order reached production. 88 of the orders on this board
      // carry no approval date - imported rows, mostly - so they fall back to
      // when they were punched rather than showing an empty cell.
      Production_Date: new Date(r.actual_2 || r.timestamp).toLocaleString('en-GB', IST),
      // Set when this entry was opened by a Re-print or a Re-order. The floor
      // asks which run it is against as soon as they see one, and the old
      // entry is still there to be looked up.
      Remake_Of: r.remake_of || '',
      Dealer_name: r.dealer_name,
      Client_name: r.client_name,
      Dropship_Address: r.dropship_address || '',
      Designer: r.india_designer || r.overseas_designer || '',
      Design_Approval_Status_From_Client: r.design_approval_status_from_client,
      Guest_Name: r.guest_name || '',
      Paper_Cutting: r.paper_cutting || '',
      Dye_Status: r.dye_status || '',
      Block_Status: r.block_status || '',
      Printing: r.printing || '',
      Printing_Type: r.printing_type || '',
      Edges: r.edges || '',
      Laser_Cutting: r.laser_cutting || '',
      Output: r.output || '',
      // Per-stage *_actual_time fields used to be sent here too - 16 of them,
      // formatted for every order and read by nothing. On 5000 orders that was
      // 80k Intl formats and most of an 8MB response.
      Card_Assembly: r.card_assembly || '',
      // Answered at the final approval, changeable from this board: the floor
      // is who finds out a job has become a rush, or that seven days are now
      // ten.
      Order_Type: r.order_type || '',
      Dispatch_Days: r.dispatch_days === null || r.dispatch_days === undefined ? '' : r.dispatch_days,
      // The client's own date, from the punch. Not the same thing as the
      // dispatch date below: this is the day it has to be with them, that is
      // the day it has to leave here.
      Delivery_Due: urgency.day(r.delivery_due_date),
      // The day it was promised for and how far past it we are, worked out
      // here rather than in the browser: the board prints its dates already
      // formatted, and parsing '04/10/2026, 4:17:04 pm' back into a date to
      // do arithmetic on it is how a board starts disagreeing with itself.
      Dispatch_Due: line ? line.due.split('-').reverse().join('/') : '',
      Days_Late: line ? line.late : 0,
      Remark: r.remark || '',
      Reason_For_Delay: r.reason_for_delay || '',
      Dispatch_Status: r.status_4 || '',
      };
    });

    // The queue only holds work still to do, so August orders that have left it
    // are on it nowhere. Count them, over the same date range as the rows above
    // - the two add up to what August has taken in, which is the sum people
    // were trying to make from the old un-dated till-count.
    //
    // This is "sent to Dispatch", not "dispatched": an order marked Ready has
    // left production but has not gone out, and it belongs in this count. It is
    // also why this number does not match a date filter on the Dispatch board -
    // that reads the dispatch date, and a Ready order has none.
    //
    // The archive already includes its dispatched orders, so it needs none.
    let dispatchedCount;
    if (!archive) {
      const [[d]] = await db.query(
        `SELECT COUNT(*) AS c FROM orders
         WHERE ${PRODUCTION_QUEUE_WHERE}
           AND ${LEFT_FOR_DISPATCH}
           AND ${ON_PRODUCTION_BOARD(false)}`,
        [PRODUCTION_ARCHIVE_FROM]
      );
      dispatchedCount = d.c;
    }

    res.json({ success: true, data, dispatchedCount });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/dashboards/production/archive
//
// The August cutoff clears out the old backlog, but it cannot help with an
// order punched last week that is never going to be finished - by date it
// belongs on the queue, and there it sits. This moves chosen orders across by
// hand, and back again, without touching anything else about them.
router.post('/production/archive', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    if (!(await canSee(user, 'productionBD'))) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(Boolean) : [];
    const toOld = req.body.archive !== false;
    if (!ids.length) return res.status(400).json({ success: false, error: 'No orders selected.' });

    // Pinned, not cleared: sending a July order back to the live queue has to
    // survive the cutoff date, which would otherwise pull it straight back.
    //
    // Coming back also means leaving Dispatch. The queue skips anything that
    // has gone out, so pinning alone left an order on neither board - off Old
    // Production because it was pinned, off the queue because it still read as
    // dispatched. The button says it goes back to production, so it does; this
    // is the same clearing the dispatch board's own Back to Production does.
    const dispatchReset = toOld
      ? ''
      : ', status_4 = NULL, actual_4 = NULL, dispatch_ready_at = NULL, dispatch_board = NULL';

    const [result] = await db.query(
      `UPDATE orders SET production_board = ?${dispatchReset}
       WHERE order_id IN (?) AND is_deleted = 0`,
      [toOld ? 'old' : 'current', ids]
    );

    // One line each, so the Logs tab can answer "who took this off the board".
    for (const id of ids) {
      await logOrderEvent(
        id,
        toOld ? 'Moved to Backup Production' : 'Moved back to Production',
        '',
        user
      );
    }

    res.json({ success: true, moved: result.affectedRows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/dashboards/production/:id
router.put('/production/:id', requireLogin, async (req, res) => {
  try {
    // The board's own grant, or the order is theirs. Production marks stages
    // on orders nobody assigned to them - that is the job - but somebody
    // with neither had no business writing here, and used to be able to.
    if (await refuseUnlessAllowed(req, res, req.params.id,
      ['productionBD', 'oldProduction'])) return;
    const orderId = req.params.id;
    const u = req.body;
    const now = new Date();

    const updates = {};
    if (u.userEmail) updates.production_updated_by = u.userEmail;

    // Stage map: field -> [status_col, time_col]
    const stageMap = {
      Guest_Name: ['guest_name', 'guest_name_actual_time'],
      Paper_Cutting: ['paper_cutting', 'paper_cutting_actual_time'],
      Printing: ['printing', 'printing_actual_time'],
      Printing_Type: ['printing_type', null],
      Edges: ['edges', 'edges_actual_time'],
      Card_Assembly: ['card_assembly', 'card_assembly_actual_time'],
      Remark: ['remark', 'remark_actual_time'],
      Reason_For_Delay: ['reason_for_delay', 'reason_for_delay_actual_time'],
      // Handing an order to Dispatch is worth a time of its own: the board
      // wants to show when it arrived, and how long it has been sitting.
      // Not actual_4 - that is the day the parcel went, which is later.
      Dispatch_Status: ['status_4', 'dispatch_ready_at'],
    };

    for (const [key, [col, timeCol]] of Object.entries(stageMap)) {
      if (u[key] !== undefined) {
        updates[col] = u[key];
        if (timeCol && u[key] && u[key] !== 'Pending' && u[key] !== 'No') {
          updates[timeCol] = now;
        }
        // Sent back to production: it is not waiting on Dispatch any more.
        if (col === 'status_4' && !u[key]) updates.dispatch_ready_at = null;
      }
    }

    // Set on the final approval and editable here. Read through the same
    // whitelist and the same integer rule as the approval box, so the two
    // cannot put different things in one column.
    if (u.Order_Type !== undefined) {
      const t = String(u.Order_Type || '').trim();
      updates.order_type = ORDER_TYPES.includes(t) ? t : null;
    }
    // The client's promised day. Blank clears it - an order that stops being
    // a rush should not leave a date behind for a board to count down from -
    // and anything that is not a plain YYYY-MM-DD is refused rather than
    // quietly stored, because every board does arithmetic on this.
    if (u.Delivery_Due !== undefined) {
      const d = String(u.Delivery_Due || '').trim();
      if (!d) updates.delivery_due_date = null;
      else if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'))) {
        updates.delivery_due_date = d;
      } else {
        return res.status(400).json({ success: false, error: 'That delivery date could not be read.' });
      }
    }
    if (u.Dispatch_Days !== undefined) {
      const n = parseInt(u.Dispatch_Days, 10);
      updates.dispatch_days = Number.isInteger(n) && n >= 0 ? n : null;
    }

    // Editable here too, whether or not it was given at punch - often it is
    // not known yet by then. Nothing is written when the box sends no answer.
    if (u.Dropship_Address !== undefined) {
      updates.dropship_address = String(u.Dropship_Address || '').trim() || null;
    }

    // Dye Status
    if (u.Dye_Status !== undefined) {
      updates.dye_status = u.Dye_Status;
      if (u.Dye_Status === 'NO DIE') { updates.no_die_actual_time = now; }
      else if (u.Dye_Status === 'DIE NOT RECEIVED') { updates.die_not_received_actual_time = now; }
      else if (u.Dye_Status === 'DIE CUTTING DONE') { updates.die_cutting_done_actual_time = now; }
      else if (u.Dye_Status === 'DIE SENT') { updates.die_sent_actual_time = now; updates.dye_status_actual_time = now; }
    }

    // Block Status
    if (u.Block_Status !== undefined) {
      updates.block_status = u.Block_Status;
      if (u.Block_Status === 'NO BLOCK') { updates.no_block_actual_time = now; }
      else if (u.Block_Status === 'BLOCK NOT RECEIVED') { updates.block_not_received_actual_time = now; }
      else if (u.Block_Status === 'BLOCK PRINTED') { updates.block_printed_actual_time = now; updates.block_status_actual_time = now; }
      else if (u.Block_Status === 'BLOCK SENT') { updates.block_sent_actual_time = now; }
    }

    // Laser Cutting
    if (u.Laser_Cutting !== undefined) {
      updates.laser_cutting = u.Laser_Cutting;
      if (u.Laser_Cutting === 'Done') { updates.done_laser_cutting_actual_time = now; }
      else if (u.Laser_Cutting === 'No') { updates.no_laser_cutting_actual_time = now; }
      else if (u.Laser_Cutting === 'Pending') { updates.pending_laser_cutting_actual_time = now; }
    }

    // Output
    if (u.Output !== undefined) {
      updates.output = u.Output;
      if (u.Output === 'Done') { updates.output_done_actual_time = now; }
      else if (u.Output === 'No') { updates.no_output_actual_time = now; }
      else if (u.Output === 'Pending') { updates.output_pending_actual_time = now; }
    }

    if (!Object.keys(updates).length) return res.json({ success: true });

    await logOrderUpdate(orderId, updates, req.session.user || u.userEmail);

    const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    await db.query(`UPDATE orders SET ${setClauses} WHERE order_id = ?`, [...Object.values(updates), orderId]);

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/dashboards/production/bulk
router.post('/production/bulk', requireLogin, async (req, res) => {
  try {
    const { updates } = req.body;
    if (!Array.isArray(updates)) return res.json({ success: false, error: 'Invalid' });

    for (const u of updates) {
      // Reuse single update logic by calling it internally
      await updateProductionOrder(u.ID, u, req.session.user);
    }
    res.json({ success: true, count: updates.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Helper for bulk production
async function updateProductionOrder(orderId, u, user) {
  const now = new Date();
  const updates = {};

  const simpleMap = {
    Guest_Name: 'guest_name',
    Paper_Cutting: 'paper_cutting',
    Printing: 'printing',
    Printing_Type: 'printing_type',
    Edges: 'edges',
    Card_Assembly: 'card_assembly',
  };

  for (const [key, col] of Object.entries(simpleMap)) {
    if (u[key] !== undefined) updates[col] = u[key];
  }

  if (u.Dye_Status !== undefined) updates.dye_status = u.Dye_Status;
  if (u.Block_Status !== undefined) updates.block_status = u.Block_Status;
  if (u.Laser_Cutting !== undefined) updates.laser_cutting = u.Laser_Cutting;
  if (u.Output !== undefined) updates.output = u.Output;
  if (u.userEmail) updates.production_updated_by = u.userEmail;

  if (!Object.keys(updates).length) return;

  await logOrderUpdate(orderId, updates, user || u.userEmail);

  const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
  await db.query(`UPDATE orders SET ${setClauses} WHERE order_id = ?`, [...Object.values(updates), orderId]);
}

// ═══════════════════════════════════════════════
// DISPATCH DASHBOARD
// ═══════════════════════════════════════════════

// GET /api/dashboards/dispatch
router.get('/dispatch', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    if (!(await canSee(user, 'dispatchBD'))) {
      return res.json({ success: true, data: [] });
    }

    // ?scope=old is the Backup Dispatch board: everything sent before the cutoff.
    // The queue itself keeps the recent work and whatever is still to go out.
    const archive = req.query.scope === 'old';

    // status_4 is only set by this dashboard, so on its own it showed the 24
    // orders handled since the system went live and hid the 1770 the sheet
    // recorded as dispatched before that. A dispatch date is the same fact
    // written down differently, so an order carrying one belongs here too.
    const [rows] = await db.query(`
      SELECT order_id, timestamp, remake_of,
             dealer_name, client_name, dropship_address,
             courier, ups_dhl_fedex_tracking_number,
             dispatch_ready_at, actual_4, status_4,
             invoice_number, invoice_amount, number_of_boxes,
             weight, volumetric_weight,
             dispatch_email, dispatch_mail_sent_at, sample_details
      FROM orders
      WHERE is_deleted = 0
        AND ${LOCAL_ORDER_OFF_BOARDS}
        AND ${LEFT_FOR_DISPATCH}
        AND ${ON_DISPATCH_BOARD(archive)}
      -- Parcels still to send first. An order sent over from production has no
      -- dispatch date yet, so it used to sort on the day it was punched - one
      -- taken in May and handed over today landed below every August dispatch,
      -- hundreds of rows down, and read as never having arrived. Sorted on the
      -- status rather than the date, because a few orders carry a date from
      -- being saved while still Ready and are no more dispatched for it.
      -- Two groups, each on the date that means something for it. An order
      -- still waiting is ordered by when it arrived here, not by a dispatch
      -- date it has no business carrying; one already gone is ordered by the
      -- day it went.
      ORDER BY ${AWAITING_DISPATCH} DESC,
               IF(${AWAITING_DISPATCH},
                  COALESCE(dispatch_ready_at, timestamp),
                  COALESCE(actual_4, dispatch_ready_at, timestamp)) DESC,
               id DESC
    `, [DISPATCH_ARCHIVE_FROM]);

    // Which of these orders have been asked for again, in one query. The old
    // entry stays on this board untouched when a re-print is raised, so
    // without this there is nothing on it to say the job came back.
    const remadeAs = new Map();
    if (rows.length) {
      const ids = rows.map(r => r.order_id);
      const [kids] = await db.query(
        `SELECT remake_of, order_id FROM orders
          WHERE is_deleted = 0 AND remake_of IN (${ids.map(() => '?').join(', ')})
          ORDER BY id ASC`,
        ids,
      );
      for (const k of kids) {
        const list = remadeAs.get(k.remake_of) || [];
        list.push(k.order_id);
        remadeAs.set(k.remake_of, list);
      }
    }

    const data = rows.map(r => ({
      ID: r.order_id,
      Display_ID: rootOrderId(r.order_id),
      Timestamp: r.timestamp ? new Date(r.timestamp).toLocaleString('en-GB', IST) : '',
      // Both ends of a repeat: the run this entry is a remake of, and the
      // entries opened because this one came back.
      Remake_Of: r.remake_of || '',
      Remade_As: remadeAs.get(r.order_id) || [],
      Dealer_name: r.dealer_name,
      Client_name: r.client_name,
      Dropship_Address: r.dropship_address || '',
      Dispatch_Courier_Name: r.courier || '',
      Docket_No: r.ups_dhl_fedex_tracking_number || '',
      // When production handed it over. Filled the moment it lands here, so
      // the board shows something the day it arrives rather than staying blank
      // until the courier is entered.
      Ready_Date: r.dispatch_ready_at ? new Date(r.dispatch_ready_at).toLocaleString('en-GB', IST) : '',
      Dispatch_Date: r.actual_4 ? new Date(r.actual_4).toLocaleString('en-GB', IST) : '',
      // A parcel with a dispatch date has gone, whatever the status column
      // says - the board reads a blank status as "Ready", which would put
      // 1760 delivered orders back in the queue.
      Dispatch_Status: r.status_4 || (r.actual_4 ? 'Dispatched' : ''),
      // This dashboard shows the invoice figures as table columns and reloads
      // them into its edit form, so unlike the others it needs them up front -
      // five fields rather than the whole row.
      Invoice_Number: r.invoice_number || '',
      Invoice_Amount: r.invoice_amount == null ? '' : r.invoice_amount,
      Number_of_Boxes: r.number_of_boxes == null ? '' : r.number_of_boxes,
      Weight: r.weight || '',
      Volumetric_Weight: r.volumetric_weight || '',
      // For the dispatch notice: where it goes, and whether it has gone
      // already, so the modal does not offer to send a second one.
      Client_Email: r.dispatch_email || '',
      Sample_Details: r.sample_details || '',
      Mail_Sent: r.dispatch_mail_sent_at
        ? new Date(r.dispatch_mail_sent_at).toLocaleString('en-GB', IST) : '',
    }));

    res.json({ success: true, data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/dashboards/dispatch/:id
router.put('/dispatch/:id', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    if (!(await canSee(user, 'dispatchBD'))) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    const { courier, docket, invoiceNo, invoiceAmount, boxes, weight, volWeight,
            userEmail, clientEmail, sendClientMail, sampleDetails, dropshipAddress } = req.body;
    const orderId = req.params.id;

    // The modal no longer asks for a status: entering the courier and saving is
    // what dispatching an order means, and the picker only ever had one useful
    // answer. An order already marked Delivered keeps that - correcting a
    // docket number a week later must not walk it back to Dispatched.
    let status = req.body.status;
    if (status === undefined) {
      const [[current]] = await db.query(
        'SELECT status_4 FROM orders WHERE order_id = ? LIMIT 1', [orderId]
      );
      const was = (current && current.status_4) || '';
      status = /deliver/i.test(was) ? was : 'Dispatched';
    }

    // invoice_amount is DECIMAL and number_of_boxes is INT: an untouched input
    // sends '', which MySQL rejects outright in strict mode and would fail the
    // whole dispatch update. Leave those columns empty instead.
    const num = v => (v === '' || v === undefined || v === null) ? null : v;

    await logOrderUpdate(orderId, {
      courier,
      ups_dhl_fedex_tracking_number: docket,
      status_4: status,
      invoice_number: invoiceNo,
      invoice_amount: num(invoiceAmount),
      number_of_boxes: num(boxes),
      weight,
      volumetric_weight: volWeight,
      dropship_address: String(dropshipAddress || '').trim() || null,
    }, req.session.user || userEmail);

    // The dispatch date is when the parcel went, so only an order that has
    // actually gone gets one. Saving with the status left on "Ready" used to
    // stamp it anyway - which is how orders ended up dated with no courier
    // against them, looking dispatched on every count while sitting on a shelf.
    // An order already gone keeps the date it went on, so correcting a docket
    // does not move it to today.
    const gone = /dispatch|deliver/i.test(status || '') ? 1 : 0;

    const mailTo = String(clientEmail || '').trim();

    await db.query(`
      UPDATE orders SET
        courier = ?, ups_dhl_fedex_tracking_number = ?, status_4 = ?,
        invoice_number = ?, invoice_amount = ?, number_of_boxes = ?,
        weight = ?, volumetric_weight = ?, dispatch_email = ?, sample_details = ?,
        dropship_address = ?,
        actual_4 = CASE WHEN ? = 1 THEN COALESCE(actual_4, NOW()) ELSE NULL END,
        dispatch_updated_by = ?
      WHERE order_id = ?
    `, [courier, docket, status, invoiceNo, num(invoiceAmount), num(boxes), weight, volWeight,
        mailTo || null, String(sampleDetails || '').trim() || null,
        String(dropshipAddress || '').trim() || null, gone, userEmail, orderId]);

    // The dispatch notice. Only when the box is ticked - a saved edit to an
    // invoice number must never mail a client again - and only for a parcel
    // that has actually gone, with something to track it by. The mail is sent
    // after the row is written and cannot undo it: the parcel has left the
    // building whether or not the client's mail server was reachable.
    let mail = null;
    if (sendClientMail && gone && mailTo) {
      const [[row]] = await db.query(
        'SELECT client_name FROM orders WHERE order_id = ? LIMIT 1', [orderId]
      );
      mail = await notifyClientDispatched({
        to: mailTo,
        orderId,
        client: row ? row.client_name : '',
        boxes,
        docket,
        courier,
        samples: String(sampleDetails || '').trim(),
      });
      if (mail.sent) {
        await db.query(
          'UPDATE orders SET dispatch_mail_sent_at = NOW() WHERE order_id = ?', [orderId]
        );
        await logOrderEvent(orderId, 'Dispatch Notice', `Emailed ${mailTo}`, req.session.user || userEmail);
      }
    }

    res.json({ success: true, mail });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/dashboards/dispatch/archive
//
// Moves chosen orders between the dispatch board and the archive by hand. The
// cutoff date sorts out the bulk of it, but the line it draws is not always
// where the office wants it, and 1,700 rows is not something anyone is going
// to reclassify one at a time.
router.post('/dispatch/archive', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    if (!(await canSee(user, 'dispatchBD'))) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(Boolean) : [];
    const toOld = req.body.archive !== false;
    if (!ids.length) return res.status(400).json({ success: false, error: 'No orders selected.' });

    // Pinned, not cleared: a parcel sent in June belongs on the live board only
    // for as long as somebody says so, and the cutoff would pull it straight
    // back otherwise.
    const [result] = await db.query(
      'UPDATE orders SET dispatch_board = ? WHERE order_id IN (?) AND is_deleted = 0',
      [toOld ? 'old' : 'current', ids]
    );

    // Moving 1,700 orders would write 1,700 log lines and bury everything else
    // in the Logs tab, so a bulk move is recorded as one entry.
    await logOrderEvent(
      ids[0],
      toOld ? 'Moved to Backup Dispatch' : 'Moved back to Dispatch',
      ids.length > 1 ? `${ids.length} orders moved together` : '',
      user
    );

    res.json({ success: true, moved: result.affectedRows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/dashboards/dispatch/:id/revert
//
// Sending an order to Dispatch is one click on the production modal, and it is
// easy to hit against the wrong row. Two columns decide which board an order
// sits on: status_4, set by that click, and actual_4, stamped when Dispatch
// saves. Clearing both is the whole reversal.
//
// What is typed on the dispatch form - courier, docket, invoice, boxes - is
// left alone. If the order does go out later that work is still there, and an
// order sent here by mistake has none of it filled in anyway.
router.put('/dispatch/:id/revert', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    if (!(await canSee(user, 'dispatchBD'))) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    const orderId = req.params.id;
    const [[order]] = await db.query(
      'SELECT status_4, actual_4 FROM orders WHERE order_id = ? AND is_deleted = 0',
      [orderId]
    );
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    if (!order.status_4 && !order.actual_4) {
      return res.status(400).json({ success: false, error: 'This order is not on the Dispatch board.' });
    }

    // The status change logs itself with its old value. The dispatch date does
    // not - actual_4 is bookkeeping the routes fill in, so it is not in the
    // audit map - and losing a recorded date is the part worth being able to
    // look up later, so it gets a line of its own when there was one.
    await logOrderUpdate(orderId, { status_4: '' }, user, 'Reverted to Production');
    if (order.actual_4) {
      await logOrderEvent(
        orderId,
        'Reverted to Production',
        'Dispatch date cleared: ' + new Date(order.actual_4).toLocaleDateString('en-GB', IST),
        user
      );
    }

    await db.query(
      `UPDATE orders SET status_4 = NULL, actual_4 = NULL, dispatch_ready_at = NULL,
         dispatch_updated_by = ? WHERE order_id = ?`,
      [user.email || user.username || '', orderId]
    );

    // Off Dispatch is certain. Where it turns up is not, and there are three
    // answers: the production queue, the Backup Production board if it reached
    // production before the cutoff, or neither - an order at "Proofing Done"
    // with no stage finished is not production's work at all. Nearly every
    // order on Dispatch is an old one, so guessing "production" would send
    // people looking on the wrong board almost every time.
    const [[back]] = await db.query(
      `SELECT COUNT(*) AS onQueue, SUM(${ON_PRODUCTION_BOARD(false)}) AS current
       FROM orders WHERE order_id = ? AND ${PRODUCTION_QUEUE_WHERE}`,
      [PRODUCTION_ARCHIVE_FROM, orderId]
    );

    const board = !Number(back.onQueue) ? 'none' : (Number(back.current) ? 'production' : 'old');
    res.json({ success: true, board });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════
// ORDER DETAILS (View modal)
// ═══════════════════════════════════════════════

// GET /api/dashboards/order-details/:id
// The three queue dashboards used to carry the full row for every order just to
// fill a modal opened one at a time. They fetch it from here instead.
router.get('/order-details/:id', requireLogin, async (req, res) => {
  try {
    // THE WIDEST OPENING THERE WAS. This hands back every column of an
    // order and asked nothing at all: a designer with no board access read
    // another designer's client and remarks by changing K-B-1 in the
    // address. The boards whose View button calls this are named, so
    // whoever works one of them still sees what their board shows.
    if (await refuseUnlessAllowed(req, res, req.params.id, VIEW_BOARDS)) return;
    const [rows] = await db.query('SELECT * FROM orders WHERE order_id = ? AND is_deleted = 0', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Order not found.' });
    res.json({ success: true, rowData: buildFullRowData(rows[0]) });
  } catch (err) {
    console.error('Order details failed:', err);
    res.status(500).json({ success: false, error: 'Server error.' });
  }
});

// ═══════════════════════════════════════════════
// ANALYTICS (O2D Summary)
// ═══════════════════════════════════════════════

// GET /api/dashboards/analytics
// PUT /api/dashboards/quick/:id — the two things Analytics lets you set
// without leaving the report.
//
// It writes one field and nothing else on purpose. The obvious shortcut was to
// reuse the Till Approval route for the re-order flag, but that route also
// writes the remarks column, so a caller with nothing to say there would blank
// whatever the designer had written.
router.put('/quick/:id', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    if (user.role !== 'SuperAdmin' && user.domain !== 'Head') {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    const orderId = req.params.id;
    const [rows] = await db.query('SELECT order_id FROM orders WHERE order_id = ? AND is_deleted = 0', [orderId]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'No such order.' });

    const updates = {};
    const now = new Date();

    // The third way an approval gets set, and it has to leave the same record
    // behind as the other two - a history that only holds what some screens
    // wrote is worse than none.
    let quickApproval = null;
    let remake = null;
    if (req.body.clientStatus !== undefined) {
      const status = String(req.body.clientStatus || '').trim();
      if (!status) return res.json({ success: false, error: 'Pick a status.' });

      // A repeat opens its own entry here too. Analytics is where somebody is
      // most likely to flag a finished order as a re-order, which is exactly
      // the case that must not write over the run that finished. The delay
      // reason below, if one was sent with it, still belongs to this order.
      remake = await raiseRemake(orderId, status, { user });
      if (!remake) {
        updates.design_approval_status_from_client = status;
        updates.actual_2 = now;
        updates.approval_updated_by = user.email || '';
        quickApproval = status;
      }
    }

    if (req.body.reasonForDelay !== undefined) {
      const reason = String(req.body.reasonForDelay || '').trim();
      if (!reason) return res.json({ success: false, error: 'Write the reason.' });
      updates.reason_for_delay = reason;
      updates.reason_for_delay_actual_time = now;
    }

    if (!Object.keys(updates).length) {
      return remake
        ? res.json({ success: true, remake })
        : res.json({ success: false, error: 'Nothing to update.' });
    }

    // The same send-back the other two approval routes do. Analytics sets the
    // approval on orders that are already finished more often than Till
    // Approval does, so leaving it out here is exactly where the gap would show.
    const back = quickApproval ? await sendBackColumns(orderId, quickApproval) : null;
    if (back) Object.assign(updates, back);
    const reset = quickApproval ? productionResetColumns(quickApproval) : null;
    if (reset) Object.assign(updates, reset);

    await logOrderUpdate(orderId, updates, user);

    const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    await db.query(`UPDATE orders SET ${setClauses} WHERE order_id = ?`, [...Object.values(updates), orderId]);

    if (back) {
      await logOrderEvent(orderId, 'Back to Production', `Marked ${quickApproval} ${whereFrom(back)}`, user);
    }
    if (reset) {
      await logOrderEvent(orderId, 'Production reset', `Stages back to Pending for the ${quickApproval}`, user);
    }
    if (quickApproval) await logApproval(orderId, quickApproval, now, user);

    res.json({ success: true, sentBack: !!back, remake });
  } catch (err) {
    console.error('Quick update failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/dashboards/today — the four numbers the Analytics cards carry
// underneath their own. Deliberately its own endpoint: it answers "what
// happened today" and must not move when someone changes the date range, and
// it is small enough to re-ask every couple of minutes without reloading a
// board of 5000 rows to do it.
router.get('/today', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    if (user.role !== 'SuperAdmin' && user.domain !== 'Head') {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    // Today according to the office, not the database server - Railway runs in
    // UTC, so between midnight and half past five CURDATE() is still yesterday
    // here and the cards would sit on the previous day's numbers.
    const today = new Date().toLocaleDateString('en-CA', IST);

    const live = `is_deleted = 0 AND ${LOCAL_ORDER_OFF_BOARDS}`;

    const count = async (sql, params) => {
      const [[row]] = await db.query(sql, params);
      return row.c;
    };

    const [total, dispatched, inDesign, inProgress, cancelledToday] = await Promise.all([
      // Orders punched today.
      count(
        `SELECT COUNT(*) AS c FROM orders
          WHERE ${live} AND remake_of IS NULL AND DATE(timestamp) = ?`,
        [today]),
      // Parcels that actually went out today, whenever the order was punched.
      count(`SELECT COUNT(*) AS c FROM orders WHERE ${live} AND DATE(actual_4) = ?`, [today]),
      // Of today's intake, what is still with the designer or waiting on the
      // client, and what has reached the floor. Same two tests the cards above
      // and the production board use.
      count(
        `SELECT COUNT(*) AS c FROM orders
          WHERE ${live} AND DATE(timestamp) = ?
            AND NOT ${DEAD_ORDER} AND NOT ${LEFT_FOR_DISPATCH} AND NOT ${REACHED_PRODUCTION}`,
        [today]
      ),
      count(
        `SELECT COUNT(*) AS c FROM orders
          WHERE ${live} AND DATE(timestamp) = ?
            AND NOT ${DEAD_ORDER} AND NOT ${LEFT_FOR_DISPATCH} AND ${REACHED_PRODUCTION}`,
        [today]
      ),
      // Cancelling leaves no date of its own on the order, so this comes from
      // the change log - which means it counts from the day logging started.
      count(
        `SELECT COUNT(DISTINCT order_id) AS c FROM order_logs
          WHERE DATE(changed_at) = ?
            AND field IN ('Design Status', 'Client Approval')
            AND LOWER(IFNULL(new_value, '')) LIKE '%cancel%'`,
        [today]
      ),
    ]);

    // What the Production Dashboard is showing right now. Analytics counts by
    // the day an order was punched, the board by the day it reached production,
    // so the two never match and the difference gets reported as a fault. Send
    // the board's own figure so the page can print both and end the argument.
    const [[board]] = await db.query(
      `SELECT COUNT(*) AS c FROM orders
       WHERE ${PRODUCTION_QUEUE_WHERE}
         AND NOT ${LEFT_FOR_DISPATCH}
         AND ${ON_PRODUCTION_BOARD(false)}`,
      [PRODUCTION_ARCHIVE_FROM]
    );

    res.json({
      success: true, date: today, total, dispatched, inDesign, inProgress,
      cancelled: cancelledToday, onProductionBoard: board.c,
    });
  } catch (err) {
    console.error("Today's numbers failed:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/analytics', requireLogin, async (req, res) => {
  try {
    const user = req.session.user;
    const role = user.role || '';
    const email = user.email || '';
    const name = user.username || '';
    const canSeeAll = role === 'SuperAdmin' || role === 'Head' || user.domain === 'Head' ||
      role.includes('Production Manager');

    // Analytics measures the work that flows through here, so local orders
    // are out for the same reason they are off the boards. Left in, 3571 rows
    // the business does not track sat in every count and chart on the page.
    // The stage tests come back from the database rather than being worked out
    // again here, so the page and the production board can never disagree about
    // whether an order has reached the floor.
    // Named rather than SELECT *. The four computed flags below stay as they
    // are - they are worked out in the database on purpose, so this page and
    // the production board cannot disagree about where an order stands - and
    // the expressions behind them read columns this list does not carry. That
    // is fine: a WHERE or a CASE can test a column the SELECT does not return.
    let query = `
      SELECT order_id, timestamp, order_punched_by,
             dealer_name, client_name, india_designer, overseas_designer,
             design_status,
             design_approval_status_from_client, actual_2,
             dispatch_days,
             card_assembly, reason_for_delay, remake_of,
             order_type, delivery_due_date,
             status_4, actual_4, courier, ups_dhl_fedex_tracking_number,
        ${DEAD_ORDER} AS is_dead,
        ${LEFT_FOR_DISPATCH} AS has_left,
        ${REACHED_PRODUCTION} AS reached,
        (${PRODUCTION_QUEUE_WHERE}
          AND NOT ${LEFT_FOR_DISPATCH}
          AND ${ON_PRODUCTION_BOARD(false)}) AS on_board
      FROM orders
      WHERE is_deleted = 0
        AND ${LOCAL_ORDER_OFF_BOARDS}
    `;
    // The archive cutoff belongs to on_board, in the SELECT, so it is the
    // first placeholder in the statement and has to be the first parameter.
    const params = [PRODUCTION_ARCHIVE_FROM];

    if (!canSeeAll) {
      // The name, exactly. This used to also match LIKE '%name%', which put
      // every one of Kanu Priya's 352 orders in front of Riya - "riya" is
      // inside "priya". A designer seeing another designer's work is worse
      // than a designer seeing none of their own, so the loose half is gone.
      query += ` AND (
        LOWER(TRIM(IFNULL(india_designer, ''))) = LOWER(TRIM(?)) OR
        LOWER(TRIM(IFNULL(overseas_designer, ''))) = LOWER(TRIM(?))
      )`;
      params.push(name, name);
    }

    query += ' ORDER BY id DESC';
    const [rows] = await db.query(query, params);

    const data = rows
      .filter(r => r.order_id)
      .map(r => {
        const indiaName = r.india_designer;
        const overseasName = r.overseas_designer;
        let designer = '';
        let team = 'Unknown';

        if (indiaName && indiaName.trim()) {
          designer = indiaName;
          team = 'India Team';
        } else if (overseasName && overseasName.trim()) {
          designer = overseasName;
          team = 'Cassie';
        }

        const line = dispatchLine(r);
        return {
          ID: rootOrderId(r.order_id),
          // A repeat is a second run of an order that was taken once. It is
          // work, and the floor and dispatch figures want it - but it is not
          // an order, and counting it as one is what put this page's Total
          // Orders above what the business had actually taken in.
          IsRepeat: !!r.remake_of,
          // Asked for at the punch, "RUSH Order" or "Normal Order" - the same
          // word the production board and the approval box both read. Due
          // date goes with it: a RUSH with no date is just a label.
          IsRush: r.order_type === 'RUSH Order',
          DueDate: r.delivery_due_date || null,
          Date: r.timestamp ? new Date(r.timestamp).toLocaleString('en-GB', IST) : '',
          RawDate: r.timestamp,
          Dealer: r.dealer_name || '',
          Client: r.client_name || '',
          PunchBy: r.order_punched_by || '',
          Designer: designer,
          Team: team,
          DesignStatus: r.design_status || '',
          ClientStatus: r.design_approval_status_from_client || '',
          ProductionStatus: r.card_assembly || '',
          // Why an order is late. Set on the production board, read on the
          // Analytics page, which is where anyone asks the question.
          ReasonForDelay: r.reason_for_delay || '',
          // Is it on the live production board right now, and since when - the
          // two facts the delay list is built from. The board test is the same
          // expression the production board itself runs, so the delayed orders
          // are always a subset of the In Production card above them.
          OnBoard: !!Number(r.on_board),
          ProductionStart: r.actual_2 || r.timestamp,
          // How many days this one was given at approval, and how far past
          // that it is now. Worked out by the same function the production
          // board uses, so the red row there and the delayed count here can
          // never disagree about which orders have run over.
          DispatchDays: line ? line.days : null,
          DaysLate: line ? line.late : 0,
          DispatchStatus: r.status_4 || '',
          // Where the order has got to, as one word. The four values are
          // exclusive and every order has one, so the cards built from them
          // always add up to the total.
          Stage: r.is_dead ? 'cancelled'
            : r.has_left ? 'dispatched'
            : r.reached ? 'production'
            : 'design',
          // When the parcel actually left, for the monthly dispatch chart.
          DispatchDone: r.actual_4,
          Courier: r.courier || '',
          Docket: r.ups_dhl_fedex_tracking_number || '',
        };
      });

    res.json({ success: true, data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════
// MASTER DATA (Dealers & Designers)
// ═══════════════════════════════════════════════

// GET /api/dashboards/master-data
router.get('/master-data', requireLogin, async (req, res) => {
  try {
    const [dealers] = await db.query('SELECT * FROM dealers ORDER BY name ASC');
    const [designers] = await db.query('SELECT * FROM designers ORDER BY india_name ASC');
    res.json({ success: true, dealers, designers });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/dashboards/form-options
router.get('/form-options', requireLogin, async (req, res) => {
  try {
    const [dealers] = await db.query('SELECT name FROM dealers ORDER BY name ASC');
    const [designers] = await db.query('SELECT india_name, overseas_name FROM designers ORDER BY india_name ASC');
    const [addOns] = await db.query('SELECT name FROM add_ons ORDER BY name ASC');
    const [[qtyRule]] = await db.query(
      `SELECT value FROM app_settings WHERE name = 'order_quantity_required'`);

    const indian = designers.map(d => d.india_name).filter(Boolean);
    const cassie = designers.map(d => d.overseas_name).filter(Boolean);

    res.json({
      success: true,
      dealers: dealers.map(d => d.name),
      indian,
      cassie,
      addOns: addOns.map(a => a.name),
      // The punch form asks the server rather than deciding for itself, so
      // turning the rule off in Manage Data reaches every open screen on its
      // next load instead of needing a deploy.
      orderQuantityRequired: !qtyRule || qtyRule.value !== '0',
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════
// ADD ONS
// The extra cards an order can carry. Managed like dealers and designers:
// listed for everyone who punches, changed only by the people who own the
// master data.
// ═══════════════════════════════════════════════
const canEditMaster = (u) => u && (u.role === 'SuperAdmin' || u.domain === 'Head');

router.get('/add-ons', requireLogin, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, name, added_by, created_at FROM add_ons ORDER BY name ASC');
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/add-ons', requireLogin, async (req, res) => {
  try {
    if (!canEditMaster(req.session.user)) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }
    const name = String(req.body.name || '').trim();
    if (!name) return res.json({ success: false, error: 'Write a name.' });

    const [dupe] = await db.query(
      'SELECT id FROM add_ons WHERE LOWER(name) = LOWER(?) LIMIT 1', [name]);
    if (dupe.length) return res.json({ success: false, error: `"${name}" is already on the list.` });

    await db.query('INSERT INTO add_ons (name, added_by) VALUES (?, ?)',
      [name, req.session.user.email || req.session.user.username || '']);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/add-ons/:id', requireLogin, async (req, res) => {
  try {
    if (!canEditMaster(req.session.user)) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }
    // Only off the list to choose from. Orders that already carry this card
    // keep it - order_add_ons holds the name, not a link to this row.
    await archiveThenDelete('add_ons', 'id = ?', [req.params.id], req, 'add-on removed');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════
// SETTINGS
// ═══════════════════════════════════════════════

router.get('/settings', requireLogin, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT name, value FROM app_settings');
    const out = {};
    for (const r of rows) out[r.name] = r.value;
    res.json({ success: true, data: out });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Only the settings named here can be set, so a typo or a crafted request
// cannot invent a row that nothing reads.
const SETTABLE = new Set(['order_quantity_required']);

router.put('/settings/:name', requireLogin, async (req, res) => {
  try {
    if (!canEditMaster(req.session.user)) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }
    const name = String(req.params.name || '');
    if (!SETTABLE.has(name)) return res.json({ success: false, error: 'No such setting.' });

    const value = req.body.value ? '1' : '0';
    await db.query(
      `INSERT INTO app_settings (name, value, updated_by) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)`,
      [name, value, req.session.user.email || ''],
    );
    res.json({ success: true, value });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════
// THE VECTOR FILE RULE - ONE SWITCH FOR BOTH HALVES
//
// The rule has two halves: nobody logs out owing artwork, and nobody calls a
// design proofed without it. They now read the same setting, so this is the
// only place either of them is turned on or off.
//
// Empty means off. Off is a real answer the office needs: while the upload
// box could not take a large file, the rule was demanding something that
// could not be supplied, and there was nowhere to say so.
// ═══════════════════════════════════════════════

const { startDate: vectorRuleFrom, SETTING: VECTOR_RULE_SETTING } = require('../../utils/vectorDuty');

// GET /api/dashboards/vector-rule
router.get('/vector-rule', requireLogin, async (req, res) => {
  try {
    const from = await vectorRuleFrom();
    // What it would be biting on right now, so switching it on is not a guess.
    let owing = 0;
    if (from) {
      const [[row]] = await db.query(
        `SELECT COUNT(*) AS n FROM orders o
          WHERE o.is_deleted = 0 AND DATE(o.timestamp) >= ?
            AND NOT EXISTS (SELECT 1 FROM order_vector_files v WHERE v.order_id = o.order_id)`,
        [from]);
      owing = Number(row.n);
    }
    res.json({ success: true, startDate: from || '', owing });
  } catch (err) {
    console.error('[vector-rule] read:', err.message);
    res.status(500).json({ success: false, error: 'Could not read the vector file rule.' });
  }
});

// PUT /api/dashboards/vector-rule
router.put('/vector-rule', requireLogin, express.json(), async (req, res) => {
  try {
    if (!canEditMaster(req.session.user)) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }
    const v = String((req.body && req.body.startDate) || '').trim();
    // Empty switches it off. Anything else has to be a real date, or the
    // rule would quietly stop applying to everything.
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      return res.status(400).json({
        success: false,
        error: 'Use a date like 2026-11-03, or leave it empty to switch the rule off.',
      });
    }
    await db.query(
      `INSERT INTO app_settings (name, value, updated_by) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)`,
      [VECTOR_RULE_SETTING, v, req.session.user.email || '']);
    res.json({ success: true, startDate: v });
  } catch (err) {
    console.error('[vector-rule] save:', err.message);
    res.status(500).json({ success: false, error: 'Could not save the vector file rule.' });
  }
});

// POST /api/dashboards/dealers
router.post('/dealers', requireLogin, async (req, res) => {
  try {
    const { name, email, mobile } = req.body;
    await db.query('INSERT INTO dealers (name, email, mobile) VALUES (?,?,?)', [name, email || '', mobile || '']);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/dashboards/dealers/:id
router.put('/dealers/:id', requireLogin, async (req, res) => {
  try {
    const { name, email, mobile } = req.body;
    await db.query('UPDATE dealers SET name=?, email=?, mobile=? WHERE id=?', [name, email, mobile, req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/dashboards/dealers/:id
router.delete('/dealers/:id', requireLogin, async (req, res) => {
  try {
    await archiveThenDelete('dealers', 'id = ?', [req.params.id], req, 'dealer removed');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/dashboards/designers
router.post('/designers', requireLogin, async (req, res) => {
  try {
    const { name, email, team } = req.body;
    // Which column the name lands in is what makes an order count as India Team
    // or Cassie later, so the caller's choice decides it rather than always
    // assuming India.
    const cols = team === 'Cassie'
      ? ['overseas_name', 'overseas_email']
      : ['india_name', 'india_email'];
    await db.query(`INSERT INTO designers (${cols[0]}, ${cols[1]}) VALUES (?,?)`, [name, email || '']);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/dashboards/designers/:id
router.put('/designers/:id', requireLogin, async (req, res) => {
  try {
    const { indiaName, indiaEmail, overseasName, overseasEmail } = req.body;
    await db.query(
      'UPDATE designers SET india_name=?, india_email=?, overseas_name=?, overseas_email=? WHERE id=?',
      [indiaName, indiaEmail, overseasName, overseasEmail, req.params.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/dashboards/designers/:id
router.delete('/designers/:id', requireLogin, async (req, res) => {
  try {
    await archiveThenDelete('designers', 'id = ?', [req.params.id], req, 'designer removed');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/dashboards/clients (unique clients from orders)
router.get('/clients', requireLogin, async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT DISTINCT client_name FROM orders 
      WHERE is_deleted = 0 AND client_name IS NOT NULL AND client_name != ''
      ORDER BY client_name ASC
    `);
    res.json({ success: true, clients: rows.map(r => r.client_name) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════
// HELPER
// ═══════════════════════════════════════════════
function buildFullRowData(r) {
  return {
    'Order ID': rootOrderId(r.order_id),
    'Repeat of an earlier run of': r.remake_of || '',
    'Timestamp': r.timestamp ? new Date(r.timestamp).toLocaleString('en-GB', IST) : '',
    'Email address': r.email_address,
    'Order Punched by': r.order_punched_by,
    'Name of Dealer': r.dealer_name,
    'Dealer E-Mail': r.dealer_email,
    'Client Name': r.client_name,
    'India Designer': r.india_designer || '',
    'Overseas Designer': r.overseas_designer || '',
    'Possible Design Time': r.possible_design_time,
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
}

// ═══════════════════════════════════════════════
// REPORT
// ═══════════════════════════════════════════════

// The production stages in the order the floor works them, and which values
// mean the stage is behind the order. "No" counts: an order with no laser
// cutting has nothing left to do at that stage. DIE SENT and BLOCK SENT do not
// - the die or block has gone out to be made and is not back yet.
const REPORT_PRODUCTION_STAGES = [
  { key: 'guest_name',    name: 'GNA',           done: ['no', 'printed'] },
  { key: 'paper_cutting', name: 'Paper Cutting', done: ['done'] },
  { key: 'dye_status',    name: 'Dye',           done: ['no die', 'die cutting done'] },
  { key: 'block_status',  name: 'Block',         done: ['no block', 'block printed'] },
  { key: 'printing',      name: 'Printing',      done: ['done'] },
  { key: 'edges',         name: 'Edges',         done: ['no', 'done'] },
  { key: 'laser_cutting', name: 'Laser Cutting', done: ['no', 'done'] },
  { key: 'output',        name: 'Output',        done: ['no', 'done'] },
  { key: 'card_assembly', name: 'Card Assembly', done: ['done'] },
];

const reportDay = (d) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');
const reportShow = (d) => (d ? new Date(d).toLocaleDateString('en-GB', IST) : '');

// The other four reports are about a day: the day an order was punched,
// approved, sent. A history line is about a moment - the same order is changed
// three times in an afternoon, and without the clock those read as three
// identical rows in no particular order.
const reportMoment = (d) => (d
  ? new Date(d).toLocaleString('en-GB', { ...IST, hour12: true,
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '');

/**
 * One row shape for every source, so the page filters and downloads them all
 * the same way. `Day` is YYYY-MM-DD for the date range; `Stage` is where the
 * order is now; `Done` is every stage already behind it.
 */
function reportRow(r, date, stage, done, extra) {
  return {
    ID: rootOrderId(r.order_id),
    Remake_Of: r.remake_of || '',
    Day: reportDay(date),
    Date: reportShow(date),
    Dealer: r.dealer_name || '',
    Client: r.client_name || '',
    Designer: r.india_designer || r.overseas_designer || '',
    Stage: stage,
    Done: done,
    ...extra,
  };
}

const REPORT_SOURCES = {
  // Everything that reached the floor, live board and backup alike, and the
  // ones already handed to Dispatch - a report is the whole record.
  production: {
    stages: [...REPORT_PRODUCTION_STAGES.map(s => s.name), 'Sent to Dispatch'],
    sql: `SELECT * FROM orders WHERE ${PRODUCTION_QUEUE_WHERE}
          ORDER BY COALESCE(actual_2, timestamp) DESC, id DESC`,
    row(r) {
      const done = [];
      let stage = '';
      for (const s of REPORT_PRODUCTION_STAGES) {
        const v = String(r[s.key] || '').trim().toLowerCase();
        if (s.done.includes(v)) done.push(s.name);
        else if (!stage) stage = s.name;
      }
      const sent = !!(r.status_4 || r.actual_4);
      if (sent) { done.push('Sent to Dispatch'); stage = 'Sent to Dispatch'; }
      else if (!stage) stage = 'Sent to Dispatch';
      const extra = {};
      for (const s of REPORT_PRODUCTION_STAGES) extra[s.name] = r[s.key] || '';
      extra['Printing Type'] = r.printing_type || '';
      extra.Remark = r.remark || '';
      return reportRow(r, r.actual_2 || r.timestamp, stage, done, extra);
    },
  },
  dispatch: {
    stages: ['Ready', 'Dispatched'],
    sql: `SELECT * FROM orders WHERE is_deleted = 0 AND ${LOCAL_ORDER_OFF_BOARDS} AND ${LEFT_FOR_DISPATCH}
          ORDER BY COALESCE(actual_4, dispatch_ready_at, timestamp) DESC, id DESC`,
    row(r) {
      const waiting = /ready/i.test(r.status_4 || '') || (!r.status_4 && !r.actual_4);
      const stage = waiting ? 'Ready' : 'Dispatched';
      return reportRow(r, r.actual_4 || r.dispatch_ready_at || r.timestamp, stage,
        waiting ? [] : ['Ready', 'Dispatched'], {
          Courier: r.courier || '',
          'Docket No': r.ups_dhl_fedex_tracking_number || '',
          'Invoice No': r.invoice_number || '',
          'Invoice Amount': r.invoice_amount == null ? '' : r.invoice_amount,
        });
    },
  },
  // The Orders Dashboard: every order punched, repeats left out as it does.
  //
  // This one carries the names. Asked for so that when something has gone
  // wrong on an order, the report can answer who had it at each step rather
  // than sending somebody to open the order and read its history.
  //
  // Each column is written by the box that owns that step - the punch form
  // fills Punched By, the approval box fills Approval By, the production and
  // dispatch boards fill their own - so a blank means nobody saved that step
  // through the app, not that nobody did it. Orders imported from the old
  // sheets carry none of them, and nothing can be invented for those.
  orders: {
    sql: `SELECT * FROM orders WHERE is_deleted = 0 AND remake_of IS NULL ORDER BY id DESC`,
    row(r) {
      const stage = currentStage(r);
      return reportRow(r, r.timestamp, stage, [], {
        'Design Status': r.design_status || '',
        // The team is not a person. Both are kept: the team is what the old
        // rows have, the address is who actually pressed the button.
        'Punched By': r.email_address || '',
        'Punched By Team': r.order_punched_by || '',
        'Approval By': r.approval_updated_by || '',
        'Production By': r.production_updated_by || '',
        'Dispatch By': r.dispatch_updated_by || '',
      });
    },
  },
  // Every correction raised, one row each.
  //
  // A correction is its own thing, not a state an order is in - the same
  // order comes back a second and a third time and each round has its own
  // date, its own fault and its own account of what was changed. The other
  // reports are one row per order and would have to pick one of those rounds
  // to show; this one shows them all.
  //
  // Whose it was is the column the office asked for this page to carry. It is
  // written at the time the correction is raised, and the ones raised before
  // that field existed come through blank rather than being guessed at.
  corrections: {
    stages: ['pending', 'done', 'delayed'],
    // Listed in that order because it reads better than alphabetical, but
    // they are not a sequence. "Stage completed" asks which stages an order
    // has already been through, and a correction has not been through
    // pending on its way to done - it is in one of the three. The page hides
    // that box when this is false.
    ordered: false,
    sql: `SELECT c.order_id, c.designer, c.fault, c.client_note, c.work_note,
                 c.delay_reason, c.raised_by, c.status, c.created_at, c.closed_at,
                 o.dealer_name, o.client_name, o.remake_of
            FROM corrections c
            LEFT JOIN orders o ON o.order_id = c.order_id
           ORDER BY c.created_at DESC, c.id DESC
           LIMIT 20000`,
    row(r) {
      const line = reportRow(r, r.created_at, (r.status || '').trim() || 'pending', [], {
        // The designer the correction landed on, which is copied at the time
        // it was raised - reassigning the order later must not silently move
        // a correction somebody has already answered. reportRow fills
        // Designer from the order, so this says the other one outright.
        'Correction on': r.designer || '',
        Whose: FAULTS[r.fault] || '',
        'What the client asked': r.client_note || '',
        'What was corrected': r.work_note || '',
        'Reason for delay': r.delay_reason || '',
        'Raised by': r.raised_by || '',
        Closed: r.closed_at ? reportShow(r.closed_at) : '',
      });
      // The order's own designer is not the question here; who the correction
      // went to is, and that is the line above.
      line.Designer = r.designer || '';
      return line;
    },
  },

  // Every change anybody has made to an order, one row per change.
  //
  // The other four reports answer "where is this order"; this one answers
  // "what happened to it, and who did it" - which is the question asked when
  // something has gone wrong, and the only one the boards cannot answer at
  // all. The Order Logs page has had this since it was built, but with no way
  // to take it away as a file and nothing on a line to say which dealer or
  // client it belonged to. Here it gets both, plus the date range and the
  // search the page already has.
  //
  // LEFT JOIN, not an inner one: an order that has been deleted still has a
  // history, and that is exactly the history somebody will come looking for.
  // Those lines come through with blank dealer and client rather than being
  // dropped.
  history: {
    sql: `SELECT l.order_id, l.action, l.field, l.old_value, l.new_value,
                 l.changed_by, l.changed_at,
                 o.dealer_name, o.client_name, o.india_designer, o.overseas_designer,
                 o.remake_of, o.is_deleted
            FROM order_logs l
            LEFT JOIN orders o ON o.order_id = l.order_id
           ORDER BY l.changed_at DESC, l.id DESC
           LIMIT 20000`,
    row(r) {
      const line = reportRow(r, r.changed_at, r.action || 'Changed', [], {
        'Changed By': r.changed_by || '',
        'What changed': r.field || '',
        From: r.old_value || '',
        To: r.new_value || '',
        // Said on the line, because a deleted order's dealer and client come
        // back blank and that would otherwise read as missing data.
        Order: r.is_deleted ? 'deleted' : '',
      });
      line.Date = reportMoment(r.changed_at);
      return line;
    },
  },
  tillApproval: {
    sql: `SELECT * FROM orders
          WHERE is_deleted = 0 AND ${LOCAL_ORDER_OFF_BOARDS}
            AND no_of_design_revision IS NOT NULL AND no_of_design_revision > 0
            AND (LOWER(design_status) LIKE '%proofing%' OR LOWER(design_status) LIKE '%approved%'
                 OR (design_approval_status_from_client IS NOT NULL AND design_approval_status_from_client != ''))
          ORDER BY id DESC`,
    row(r) {
      const stage = (r.design_approval_status_from_client || '').trim() || 'Awaiting Client';
      return reportRow(r, r.actual_2 || r.actual_1 || r.timestamp, stage, [], {
        Revisions: r.no_of_design_revision || '',
        Remarks: r.remarks || '',
      });
    },
  },
};

// GET /api/dashboards/report?source=production|dispatch|orders|tillApproval|corrections|history
router.get('/report', requireLogin, async (req, res) => {
  try {
    if (!(await canSee(req.session.user, 'report'))) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }
    const src = REPORT_SOURCES[req.query.source];
    if (!src) return res.status(400).json({ success: false, error: 'Unknown report.' });

    const [rows] = await db.query(src.sql);
    const data = rows.map(r => src.row(r));

    // Production and Dispatch have a fixed order of stages; the other two are
    // whatever status the orders actually carry.
    const stages = src.stages || [...new Set(data.map(d => d.Stage).filter(Boolean))].sort();
    // A source can name its stages and still say they are not a sequence -
    // Corrections does, so the "Stage completed" box stays hidden there.
    const ordered = src.ordered === undefined ? !!src.stages : src.ordered;
    res.json({ success: true, data, stages, ordered });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
