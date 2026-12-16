const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('./db');
const pmsEngine = require('../utils/pms/engine');

// Runs schema.sql on first boot so a fresh database sets itself up. There is no
// ORM here to sync models, and hosted MySQL (Railway, PlanetScale) hands you an
// already-created database — so the file's CREATE DATABASE/USE header has to go
// before the statements can run against whatever DB_NAME points at.
function statementsFrom(sql) {
  return sql
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n')
    .replace(/CREATE\s+DATABASE[^;]*;/i, '')
    .replace(/USE\s+[^;]*;/i, '')
    .split(';')
    .map(s => s.trim())
    .filter(Boolean);
}

// The first admin is created from the environment, never from a hash in the
// repo — a committed hash is a password every reader of the repo knows. With no
// ADMIN_PASSWORD set, no account is created rather than falling back to a
// guessable default.
async function seedAdmin() {
  const [users] = await db.query('SELECT id FROM users LIMIT 1');
  if (users.length) return { seeded: false, reason: 'users already exist' };

  const password = process.env.ADMIN_PASSWORD;
  if (!password) return { seeded: false, reason: 'ADMIN_PASSWORD not set' };

  const email = process.env.ADMIN_EMAIL || 'admin@arabella.com';
  const hash = await bcrypt.hash(password, 10);
  await db.query(
    `INSERT INTO users (emp_id, username, email, password, role, domain)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['EMP001', 'Admin', email, hash, 'SuperAdmin', 'Head'],
  );
  return { seeded: true, email };
}

// Columns added to a table that already exists. schema.sql cannot deliver
// these: every CREATE in it is IF NOT EXISTS, so on a live database the whole
// file is a no-op and a new column inside `orders` never arrives. Twice now
// that has meant running an ALTER against production by hand before a deploy
// could work.
//
// Each entry is checked before it is applied, so this is safe to run on every
// boot and a database that already has the column is left alone.
const COLUMN_MIGRATIONS = [
  // Sagar's "US$ 50 additional shipping fees" box, added to the staff
  // calculator after pricing_quotes had already been deployed.
  { table: 'pricing_quotes', column: 'extra_charge', type: 'DECIMAL(18,2) DEFAULT 0' },
  // Fonts became four shelves - Serif, Sans Serif, Script, Display &
  // Decorative - after the catalogue had been live for a season.
  { table: 'catalogue_items', column: 'sub_category', type: 'VARCHAR(40) DEFAULT NULL' },
  // The pricing module grew a rush fee after the quotes table had already
  // been deployed, and CREATE TABLE IF NOT EXISTS does not add a column to a
  // table that is already there.
  // Both prospect lists learned to carry a flat/suite number and to say who
  // last corrected an address, after they had been imported.
  { table: 'bf_prospects', column: 'suite', type: 'VARCHAR(120) DEFAULT NULL' },
  { table: 'bf_prospects', column: 'address_edited_by', type: "VARCHAR(150) DEFAULT ''" },
  { table: 'bf_prospects', column: 'address_edited_at', type: 'DATETIME NULL' },
  { table: 'cc_prospects', column: 'address_edited_by', type: "VARCHAR(150) DEFAULT ''" },
  { table: 'cc_prospects', column: 'address_edited_at', type: 'DATETIME NULL' },
  // Marking a shop Active now opens it on the Prospects list, and the row
  // remembers which one so a second marking does not open a second row.
  { table: 'bf_prospects', column: 'prospect_id', type: 'INT NULL' },
  { table: 'cc_prospects', column: 'prospect_id', type: 'INT NULL' },
  // The activity log learned to say which screen somebody was on when they
  // left, after it had been collecting rows for a year.
  { table: 'activity_log', column: 'screen', type: "VARCHAR(80) DEFAULT ''" },
  // Urgent orders got a promised date at the punch, after the orders table
  // had been live for a year.
  { table: 'orders', column: 'delivery_due_date', type: 'DATE NULL' },
  { table: 'pricing_quotes', column: 'rush_fee_percent', type: 'DECIMAL(6,2) DEFAULT 0' },
  { table: 'pricing_quotes', column: 'source', type: "VARCHAR(20) DEFAULT 'internal'" },
  { table: 'pricing_quotes', column: 'customer_email', type: 'VARCHAR(255) DEFAULT NULL' },
  { table: 'pricing_quotes', column: 'rush_fee_amount', type: 'DECIMAL(18,2) DEFAULT 0' },
  // The office works the Carlson Craft list by marking shops active or
  // inactive and writing a note on them. The table was imported before any of
  // that was asked for, so it arrives this way.
  { table: 'cc_prospects', column: 'status', type: 'VARCHAR(20) DEFAULT NULL' },
  { table: 'cc_prospects', column: 'remark', type: 'TEXT' },
  { table: 'cc_prospects', column: 'status_updated_by', type: "VARCHAR(150) DEFAULT ''" },
  { table: 'cc_prospects', column: 'status_updated_at', type: 'DATETIME DEFAULT NULL' },
  { table: 'orders', column: 'printing_type', type: 'VARCHAR(60)' },
  { table: 'orders', column: 'production_archived_at', type: 'DATETIME NULL' },
  // Which production board this order is pinned to, overriding the cutoff
  // date. NULL means the date decides. production_archived_at came first and
  // could only pin an order to the old board, which left no way to pull a
  // July order onto the live one; `after` carries those pins over.
  // When production handed the order to Dispatch. Separate from actual_4,
  // which is the day the parcel actually went.
  //
  // Orders already sitting on the dispatch board when this column arrived have
  // no handover time recorded anywhere - except the change log, which has been
  // writing down every status_4 change since the Logs tab went in. Take the
  // first one per order. Anything handed over before that is simply not
  // recoverable, and stays blank rather than being guessed at.
  {
    table: 'orders',
    column: 'dispatch_ready_at',
    type: 'DATETIME NULL',
    after: `UPDATE orders o
              JOIN (
                SELECT order_id, MIN(changed_at) AS first_set
                FROM order_logs
                WHERE field = 'Dispatch Status' AND IFNULL(new_value, '') <> ''
                GROUP BY order_id
              ) l ON l.order_id = o.order_id
              SET o.dispatch_ready_at = l.first_set
            WHERE o.dispatch_ready_at IS NULL`,
  },
  // Which dispatch board this order is pinned to, overriding the cutoff date.
  // Same three states as production_board: 'old', 'current', or NULL to let
  // the date decide.
  { table: 'orders', column: 'dispatch_board', type: "VARCHAR(10) NULL" },
  {
    table: 'orders',
    column: 'production_board',
    type: "VARCHAR(10) NULL",
    after: "UPDATE orders SET production_board = 'old' WHERE production_archived_at IS NOT NULL",
  },
  // Where the dispatch notice goes. Its own column rather than dealer_email:
  // that is the dealer's address off the punch form, and the person waiting on
  // the parcel is often somebody else.
  { table: 'orders', column: 'dispatch_email', type: 'VARCHAR(150) NULL' },
  // When the client was last told. Kept so the box does not tick itself again
  // on an order already emailed - correcting an invoice number a week later
  // must not send a second dispatch notice.
  { table: 'orders', column: 'dispatch_mail_sent_at', type: 'DATETIME NULL' },
  // What went in the parcel besides the order. Samples travel with a dispatch
  // often enough that the client should be told in the same mail, and free
  // text because no two are the same - "2 sample kits, gold foil swatch".
  { table: 'orders', column: 'sample_details', type: 'TEXT NULL' },
  // How many of the invitation itself. Nullable, and every order punched
  // before this arrived carries NULL - the field became compulsory from the
  // day it went in, not retrospectively.
  { table: 'orders', column: 'order_quantity', type: 'INT NULL' },
  // How urgent the run is and how long it has, taken with the final approval.
  // Blank on everything approved before this existed, which is honest: nobody
  // was asked.
  // Offline at the office or online over a link, and the link. Blank on
  // everything booked before this, which is read as offline - that is what
  // those were.
  { table: 'recruit_candidates', column: 'interview_mode', type: "VARCHAR(10) DEFAULT ''" },
  { table: 'recruit_candidates', column: 'interview_link', type: "VARCHAR(500) DEFAULT ''" },
  { table: 'orders', column: 'order_type', type: 'VARCHAR(20) NULL' },
  { table: 'orders', column: 'dispatch_days', type: 'INT NULL' },
  // The order this one is a repeat of. Set on the new entry a Re-print or a
  // Re-order opens, blank on everything else. Holds the plain number even when
  // the repeat is itself being repeated, so every run of a job points at the
  // one number the office, the dealer and the invoice all use.
  { table: 'orders', column: 'remake_of', type: 'VARCHAR(20) NULL' },
  // Whose doing a correction is. Blank on the ones raised before this existed -
  // nobody wrote it down at the time, and filling it in now would be inventing
  // it, so the screen shows those as "not recorded" rather than guessing.
  { table: 'corrections', column: 'fault', type: 'VARCHAR(20) NULL' },
  // What the offer letter needs. recruit_candidates went in three days before
  // these did, so schema.sql cannot deliver them - every CREATE in it is
  // IF NOT EXISTS, and the table already exists.
  { table: 'recruit_candidates', column: 'department', type: "VARCHAR(255) DEFAULT ''" },
  { table: 'recruit_candidates', column: 'work_location', type: "VARCHAR(255) DEFAULT ''" },
  { table: 'recruit_candidates', column: 'offer_valid_till', type: 'DATE NULL' },
  { table: 'recruit_candidates', column: 'offer_sent_at', type: 'DATETIME NULL' },
  // Asked for on the bulk upload sheet, so they arrive with the import rather
  // than being typed in afterwards for everybody already on it.
  { table: 'recruit_candidates', column: 'current_location', type: "VARCHAR(255) DEFAULT ''" },
  { table: 'recruit_candidates', column: 'notice_period', type: "VARCHAR(60) DEFAULT ''" },
  // Both came off the office's real list, which carried a sourcing column and
  // a Status column full of call outcomes rather than stages. See the comments
  // on the table itself for why the outcome does not go in `notes`.
  { table: 'recruit_candidates', column: 'sourcing', type: "VARCHAR(160) DEFAULT ''" },
  { table: 'recruit_candidates', column: 'internal_remark', type: 'TEXT NULL' },
  // Where somebody signed in from. activity_log predates both by a long way,
  // so its 1,400 existing rows keep the blank they were written with.
  { table: 'activity_log', column: 'ip_address', type: "VARCHAR(64) DEFAULT ''" },
  { table: 'activity_log', column: 'location', type: "VARCHAR(160) DEFAULT ''" },
  // The browser's own position, where it was allowed. See the table comment:
  // a street address cannot come from an IP, only from here.
  { table: 'activity_log', column: 'latitude', type: 'DECIMAL(10,7) NULL' },
  { table: 'activity_log', column: 'longitude', type: 'DECIMAL(10,7) NULL' },
  { table: 'activity_log', column: 'accuracy_m', type: 'INT NULL' },
  // The grid-sized copy, added after the full pictures were already in.
  { table: 'catalogue_items', column: 'thumb', type: 'MEDIUMBLOB NULL' },
  // Envelope Linears started out pointing at Drive and keeping only a
  // thumbnail here. Opening a design then meant a Drive page in a new tab,
  // when what the office wanted was the picture itself over the grid - the
  // way the design catalogue has always worked. So the full bytes live here
  // too, and these two arrive on tables that already exist.
  { table: 'envelope_linear_items', column: 'bytes', type: 'MEDIUMBLOB NULL' },
  { table: 'envelope_linear_items', column: 'mime_type', type: "VARCHAR(80) DEFAULT 'image/jpeg'" },
  // Added once designs started being named after the category they are in.
  { table: 'envelope_linears', column: 'code_next', type: 'INT DEFAULT 0' },
  // Added when the search box learned to answer "blue flower".
  { table: 'envelope_linear_items', column: 'tags', type: "VARCHAR(500) DEFAULT ''" },
  // Where a dropship order actually goes, as opposed to the dealer's own
  // address. Editable from any stage - Orders Dashboard, Till Approval,
  // Production or Dispatch - since it is often not known yet at punch time.
  { table: 'orders', column: 'dropship_address', type: 'TEXT NULL' },
  // Ticked on Till Approval once the process file has been printed for the
  // floor. The office's own checklist - nothing downstream reads it.
  { table: 'orders', column: 'process_file_printed', type: 'TINYINT(1) DEFAULT 0' },
  // How long the meeting actually ran, in minutes - added the same day as the
  // Meeting tab itself, after the first deploy had already gone out.
  { table: 'meetings', column: 'duration_minutes', type: 'INT NOT NULL DEFAULT 0' },
];

async function addMissingColumns() {
  // One question for the whole list, not one per entry. A SHOW COLUMNS each
  // was 33 round trips, and the server is far enough from the database that a
  // round trip costs about a quarter of a second - so the check alone was
  // adding eight seconds to every cold start, and another quarter-second each
  // time somebody added a column here.
  const tables = [...new Set(COLUMN_MIGRATIONS.map(m => m.table))];
  const [rows] = await db.query(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN (${tables.map(() => '?').join(', ')})`,
    tables,
  );
  const have = new Set(rows.map(r => String(r.t).toLowerCase() + '.' + String(r.c).toLowerCase()));

  const added = [];
  for (const m of COLUMN_MIGRATIONS) {
    if (have.has(m.table.toLowerCase() + '.' + m.column.toLowerCase())) continue;
    await db.query(`ALTER TABLE \`${m.table}\` ADD COLUMN \`${m.column}\` ${m.type}`);
    if (m.after) await db.query(m.after);
    added.push(`${m.table}.${m.column}`);
  }
  return added;
}

/**
 * Sections that were renamed, and the grants that have to follow them.
 *
 * A section's id is what `user_sections` keys a grant on. Rename the id and
 * every grant quietly points at a section that no longer exists: the role
 * rule still lets a SuperAdmin in, so the screen looks fine to whoever
 * checks it, and everybody who had been GIVEN the page loses it without a
 * word. That is the worst shape a bug can take - invisible to the person
 * who would notice.
 *
 * So each rename is written here once and the rows are moved on the next
 * boot. It runs every time and costs one UPDATE that matches nothing after
 * the first; cheaper than remembering to run it by hand on live.
 */
const SECTION_RENAMES = [
  // 25 November: CC Prospects became Bella Papers, a room with the Carlson
  // Craft list as its first line.
  { from: 'ccProspects', to: 'bellaPapers' },
];

async function moveRenamedGrants() {
  const moved = [];
  for (const r of SECTION_RENAMES) {
    // A person could already hold both - granted the new name since the
    // rename, say - and the table has one row per user per section. The
    // delete clears that collision first, then the rest move across.
    await db.query(
      `DELETE old FROM user_sections old
         JOIN user_sections kept
           ON kept.user_id = old.user_id AND kept.section = ?
        WHERE old.section = ?`, [r.to, r.from]);
    const [res] = await db.query(
      'UPDATE user_sections SET section = ? WHERE section = ?', [r.to, r.from]);
    if (res.affectedRows) moved.push(r.from + ' -> ' + r.to + ' (' + res.affectedRows + ')');
  }
  return moved;
}

/**
 * The three names the office gave for the GNA list, put in once.
 *
 * Only when the table is empty. Seeding on every boot would undo a deletion
 * the next time the app restarted, which is a worse bug than an empty list.
 */
const GNA_SEED = ['Ram Chandra Sharma', 'Dinesh', 'Rakesh'];

async function seedGnaDesigners() {
  const [[row]] = await db.query('SELECT COUNT(*) AS c FROM gna_designers');
  if (row.c) return 0;
  await db.query(
    `INSERT INTO gna_designers (name, added_by) VALUES ${GNA_SEED.map(() => '(?, ?)').join(', ')}`,
    GNA_SEED.flatMap(n => [n, 'setup']),
  );
  return GNA_SEED.length;
}

/**
 * The cards the office named, put in once.
 *
 * Only when the table is empty, for the same reason as the GNA list: seeding
 * on every boot would bring back a card somebody had deleted.
 */
const ADD_ON_SEED = [
  'RSVP Card', 'Thank You Card', 'Accommodation Card', 'Welcome Card',
  'Map Card', 'Rehearsal Dinner Card', 'Details Card', 'Direction Card',
  'Place Card', 'Menu Card', 'Program Card', 'Escort Card',
  'Reception Card', 'Parking Card', 'Tag',
];

async function seedAddOns() {
  const [[row]] = await db.query('SELECT COUNT(*) AS c FROM add_ons');
  if (row.c) return 0;
  await db.query(
    `INSERT INTO add_ons (name, added_by) VALUES ${ADD_ON_SEED.map(() => '(?, ?)').join(', ')}`,
    ADD_ON_SEED.flatMap(n => [n, 'setup']),
  );
  return ADD_ON_SEED.length;
}

/**
 * The settings that have a sensible starting position, written once each.
 *
 * INSERT IGNORE rather than a count: a second setting added later has to be
 * seeded even though the table is no longer empty, and a value the office has
 * since changed must not be put back.
 */
const SETTING_SEED = [
  // One counter for every liner code in the catalogue - see
  // routes/api/envelopeLinears.js's nextLinerNumber(). INSERT IGNORE, so a
  // database that already has one (live, after the 8 December renumber) is
  // left exactly where it was rather than put back to zero.
  ['liner_code_next', '0'],
  // Order Quantity is compulsory on a punch. The office asked to be able to
  // relax that themselves rather than come back for a code change.
  ['order_quantity_required', '1'],
  // The day the PMS step board starts counting, as YYYY-MM-DD. Empty means
  // off, and off is how it ships: until somebody sets a date, punching an
  // order writes no steps and the board stays empty. Switching it on is a
  // decision about the floor's working day, not something a deploy should
  // make on its own.
  ['pms_start_date', ''],

  // The day the vector-file rule starts biting. Set rather than blank because
  // the office asked for it to begin the day it went in - and because a rule
  // with no date applied to all of history would have opened with 1,100
  // orders pending against one designer, every one of them for a job finished
  // months before the upload existed. Moved or emptied from Step Settings.
  ['vector_rule_start_date', '2026-10-28'],

];

/**
 * ENVELOPE LINEARS — the five sections and what is in them.
 *
 * The office gave the structure before the artwork, so the tab is useful the
 * day it ships: every category is on screen, greyed, saying it has no PDF
 * yet, and the import fills them in as the files arrive. The alternative was
 * an empty page and a promise.
 *
 * Seeded only into an empty table, like the add-ons above. These names get
 * edited - "Judaica" will be spelt three ways before anybody is happy - and
 * a deploy that put the first spelling back would be a deploy that undid
 * somebody's afternoon.
 *
 * Written exactly as the office wrote them, slashes and ampersands included.
 * They are text in a row, not file names, so nothing here has to survive
 * being a folder on Windows - which "Birds / Butterflies / Wildlife" could
 * not.
 */
const ENVELOPE_LINEAR_SEED = [
  ['Classic & Traditional', [
    'Floral & Botanical', 'Damask & Ornamental', 'Toile & Scenic',
    'Heritage & Vintage', 'Chinoiserie',
  ]],
  ['Modern & Contemporary', [
    'Playful & Whimsical', 'Abstract & Artistic', 'Geometric & Art Deco',
    'Minimal & Micro Pattern', 'Stripes, Checks & Lattice',
  ]],
  ['Nature / Places / Destinations', [
    'Coastal & Nautical', 'Mediterranean & Destination', 'Cityscapes & Maps',
    'Birds / Butterflies / Wildlife',
  ]],
  ['Celebrations & Personalisation', [
    'Monograms, Crests & Personalised', 'Jewish Heritage & Judaica',
    'Holiday & Seasonal', 'Romantic & Feminine',
  ]],
  ['Speciality & Statement', [
    'Embossed / Debossed', 'Foil Friendly & Metallic', 'Bold & Statement Prints',
  ]],
];

async function seedEnvelopeLinears() {
  const [[row]] = await db.query('SELECT COUNT(*) AS c FROM envelope_linears');
  if (row.c) return 0;
  const rows = [];
  ENVELOPE_LINEAR_SEED.forEach(([section, cats], si) => {
    cats.forEach((category, oi) => rows.push([section, category, si, oi]));
  });
  await db.query(
    `INSERT INTO envelope_linears (section, category, section_order, sort_order, is_active)
     VALUES ${rows.map(() => '(?,?,?,?,1)').join(', ')}`,
    rows.flat(),
  );
  // The designs that go in them arrive by import - see
  // scripts/import-envelope-linears.py. This seeds the shelf, not the books.
  return rows.length;
}

/**
 * THE FONT LIBRARY'S FIVE DOWNLOADS, put in once.
 *
 * Four shelves and the bound volume. The link is empty here and filled in
 * from the office: the files are 8 to 152MB and live in Drive, because
 * Vercel will not pass a reply bigger than 4.5MB and so they could never
 * come out of this app however the button were written.
 *
 * The count is text, not a number counted from the pages. A page carries
 * several faces, so the only figure the office can stand behind is the one
 * they counted themselves - and "125+" is a thing they may want to say.
 * Empty means the chip shows how many pages the shelf has, which is at
 * least true without anybody checking it.
 *
 * INSERT IGNORE: the office's own wording and links must survive a boot.
 */
const FONT_SHELF_SEED = [
  ['serif', 'Serif', 1],
  ['sans-serif', 'Sans Serif', 2],
  ['script', 'Script', 3],
  ['display', 'Display & Decorative', 4],
  // Not a shelf - the whole library in one file, which is the button at the
  // top of the page. Kept in the same table so one screen edits all five.
  //
  // Named as the client names it, because that is the name on the file they
  // sent and the name a customer will see land in their downloads folder.
  ['library', 'Arabella Papers Font Library', 0],
];

async function seedFontShelves() {
  let n = 0;
  for (const [key, label, order] of FONT_SHELF_SEED) {
    const [res] = await db.query(
      'INSERT IGNORE INTO font_library (shelf, label, sort_order, updated_by) VALUES (?, ?, ?, ?)',
      [key, label, order, 'setup'],
    );
    n += res.affectedRows || 0;
  }
  return n;
}

async function seedSettings() {
  let n = 0;
  for (const [name, value] of SETTING_SEED) {
    const [res] = await db.query(
      'INSERT IGNORE INTO app_settings (name, value, updated_by) VALUES (?, ?, ?)',
      [name, value, 'setup'],
    );
    n += res.affectedRows || 0;
  }
  return n;
}

/**
 * The approval each order already carries, put into the history once.
 *
 * orders.actual_2 holds the latest approval and nothing else, so this is all
 * the history that can be recovered - the rounds it overwrote are gone. It is
 * still worth having: without it every order looks as though it was never
 * approved until the next time somebody touches it.
 *
 * Only into an empty table. Running it again would be harmless (the unique key
 * catches repeats) but it would also be pointless work on every boot.
 */
async function seedApprovalHistory() {
  const [[row]] = await db.query('SELECT COUNT(*) AS c FROM order_approvals');
  if (row.c) return 0;
  const [res] = await db.query(
    `INSERT IGNORE INTO order_approvals (order_id, status, approved_at, approved_by)
     SELECT order_id,
            TRIM(design_approval_status_from_client),
            actual_2,
            COALESCE(approval_updated_by, 'before this was recorded')
       FROM orders
      WHERE is_deleted = 0
        AND actual_2 IS NOT NULL
        AND TRIM(IFNULL(design_approval_status_from_client, '')) <> ''`,
  );
  return res.affectedRows || 0;
}

/**
 * What this build of the app expects the database to look like.
 *
 * Everything below changes the schema or the seeds; anything else does not.
 * If the database already carries this fingerprint, the whole build is work
 * that has already been done, and the only thing it can produce is delay.
 */
function fingerprint(sql) {
  // The statements, not the file: editing a comment in schema.sql changes
  // nothing about the database, and should not cost the next cold start
  // twenty seconds to prove it.
  return crypto.createHash('sha1').update(JSON.stringify([
    statementsFrom(sql), COLUMN_MIGRATIONS, GNA_SEED, ADD_ON_SEED, SETTING_SEED,
    ENVELOPE_LINEAR_SEED, FONT_SHELF_SEED,
    // A rename moves rows in user_sections and touches nothing in
    // schema.sql, so without it here the build would decide it had already
    // been done and skip the one thing that had not: every grant would
    // still point at the old id and the people who had been given the page
    // would quietly lose it.
    SECTION_RENAMES,
  ])).digest('hex').slice(0, 16);
}

const STAMP = 'schema_fingerprint';

/**
 * Has this database already been built by this build of the app?
 *
 * One query, and it answers for all seventy-odd below. A fresh database has
 * neither the table nor the row, and both come back as "no".
 */
async function alreadyBuilt(want) {
  try {
    const [[row]] = await db.query('SELECT value FROM app_settings WHERE name = ? LIMIT 1', [STAMP]);
    return !!row && row.value === want;
  } catch (err) {
    return false;
  }
}

async function build() {
  const [existing] = await db.query("SHOW TABLES LIKE 'users'");
  const created = !existing.length;

  // Run every time the fingerprint has moved, not only on an empty database.
  // Each statement is a CREATE TABLE IF NOT EXISTS, so an existing database
  // keeps what it has and a table added since it was set up - order_logs was
  // one - arrives on its own instead of being created by hand.
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  for (const statement of statementsFrom(sql)) {
    await db.query(statement);
  }

  const columns = await addMissingColumns();
  // Before the seeds: a grant that points at an id nobody uses any more is
  // an access check that silently says no.
  const renamed = await moveRenamedGrants();

  // Checked even when the tables already exist, so a database that lost its
  // users can still be recovered by setting ADMIN_PASSWORD and restarting.
  // That recovery now needs FORCE_SCHEMA_CHECK=1 as well, because an unchanged
  // schema is otherwise skipped - see ensureSchema.
  const admin = await seedAdmin();
  const gna = await seedGnaDesigners();
  const addOns = await seedAddOns();
  const settings = await seedSettings();
  const fontShelves = await seedFontShelves();
  const approvals = await seedApprovalHistory();
  // The PMS step catalogue. Only ever onto an empty table, so the TATs the
  // office fills in from the floor are not pushed back to null on the next
  // boot - see seedSteps.
  const pmsSteps = await pmsEngine.seedSteps();
  // The five Envelope Linears sections and their categories, onto an empty
  // table only - see seedEnvelopeLinears.
  const envelopeLinears = await seedEnvelopeLinears();
  return { created, admin, columns, renamed, gna, addOns, settings, fontShelves,
           approvals, pmsSteps, envelopeLinears };
}

/**
 * Build the schema, unless the database says it is already this one.
 *
 * THE REASON THIS EXISTS. The build is about seventy-seven queries run one
 * after another, and on the live site a single query to the database and back
 * costs roughly a quarter of a second - the function and the database are not
 * near each other. That is some twenty seconds, paid by whoever happens to be
 * the first person to touch a newly started instance. Vercel starts instances
 * often, so that was not a rare event: it was the office watching a screen
 * think, several times a day, for work that had been finished months ago.
 *
 * So: one query to ask, and the rest only when the answer has moved. The
 * stamp is written last, after everything it vouches for has succeeded, so a
 * build that falls over halfway is retried rather than remembered.
 */
async function run() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const want = fingerprint(sql);

  if (!process.env.FORCE_SCHEMA_CHECK && await alreadyBuilt(want)) {
    return { skipped: true, fingerprint: want };
  }

  const out = await build();
  await db.query(
    `INSERT INTO app_settings (name, value, updated_by) VALUES (?, ?, 'setup')
       ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = 'setup'`,
    [STAMP, want],
  );
  return Object.assign({ fingerprint: want }, out);
}

let ready = null;

// One shared promise per process, so concurrent requests during a cold start
// don't each try to build the schema. A failure clears it, letting the next
// request retry instead of leaving the app permanently broken.
function ensureSchema() {
  if (!ready) {
    ready = run().catch(err => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

module.exports = { ensureSchema, statementsFrom, ENVELOPE_LINEAR_SEED };
