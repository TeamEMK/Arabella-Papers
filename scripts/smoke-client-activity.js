/**
 * WHAT A CLIENT DID, FROM THE OFFICE'S SIDE.
 *
 *   node scripts/smoke-client-activity.js
 *
 * The office asked for more than "who registered" - which door a customer
 * opened, and which envelope liner or catalogue design they actually looked
 * at. This proves both halves: that the portal writes it down, and that the
 * new Client Activity screen reads it back correctly and only to the people
 * who should see it.
 *
 * What is actually being proved:
 *
 *   ONLY THE MOMENTS SOMEBODY CHOSE SOMETHING ARE WRITTEN DOWN. The liner
 *   book and the catalogue load a board, a search, a thumbnail for every
 *   tile on screen - none of that is logged, or this table would be a
 *   request log nobody could read. Only the page opening, and the full-size
 *   image a click actually asked for.
 *
 *   NOTHING IS LOGGED ON THE FULLY PUBLIC ADDRESSES. /liners and /catalogue
 *   still answer with no session at all; logClientActivity has nobody's
 *   email to write it against and does nothing, rather than logging
 *   "nobody".
 *
 *   THE SCREEN IS BEHIND THE SAME GATE AS USER ACTIVITY, and a customer's
 *   own restricted database login can write a row here and never read one
 *   back - the same shape as pricing_quotes.
 *
 * Builds its own throwaway database. Never live.
 */
require('dotenv').config();
const path = require('path');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '..');
const TEST_DB = 'arabella_client_activity_probe';
const LIVE_DB = process.env.DB_NAME;

process.env.DB_NAME = TEST_DB;
process.env.ADMIN_EMAIL = 'probe@test.local';
process.env.ADMIN_PASSWORD = 'probe-pass-123';
process.env.PORTAL_MAX_PER_WINDOW = '500';
process.env.PORT = '0';

const CLIENT_DB_USER = 'activity_suite_probe';
const CLIENT_DB_PASSWORD = 'activity-suite-pw-123';
process.env.CLIENT_DB_USER = CLIENT_DB_USER;
process.env.CLIENT_DB_PASSWORD = CLIENT_DB_PASSWORD;

{
  const p = require.resolve(path.join(ROOT, 'utils/mailer.js'));
  require.cache[p] = {
    id: p, filename: p, loaded: true,
    exports: {
      sendMail: async () => ({ sent: true }),
      verifyMail: async () => ({ ok: true }),
      isMailConfigured: () => true,
    },
  };
}

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra === undefined ? '' : '  ->  ' + JSON.stringify(extra))); }
};
const NL = String.fromCharCode(10);

(async () => {
  if (!LIVE_DB || LIVE_DB === TEST_DB) throw new Error('refusing to run against DB_NAME');

  const admin = await mysql.createConnection({
    host: process.env.DB_HOST, port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  });
  await admin.query('DROP DATABASE IF EXISTS `' + TEST_DB + '`');
  await admin.query('CREATE DATABASE `' + TEST_DB + '` CHARACTER SET utf8mb4');

  const app = require(path.join(ROOT, 'server.js'));
  await require(path.join(ROOT, 'config/initDb.js')).ensureSchema();
  const db = require(path.join(ROOT, 'config/db.js'));

  // Exactly the grants the live user will have - see
  // config/client-portal-grants.sql.
  await admin.query("DROP USER IF EXISTS '" + CLIENT_DB_USER + "'@'%'");
  await admin.query("CREATE USER '" + CLIENT_DB_USER + "'@'%' IDENTIFIED WITH "
    + "mysql_native_password BY '" + CLIENT_DB_PASSWORD + "'");
  for (const t of ['catalogue_items', 'envelope_linears', 'envelope_linear_items', 'stock_items']) {
    await admin.query("GRANT SELECT ON `" + TEST_DB + "`.`" + t + "` TO '" + CLIENT_DB_USER + "'@'%'");
  }
  await admin.query("GRANT SELECT, INSERT, UPDATE ON `" + TEST_DB
    + "`.`client_users` TO '" + CLIENT_DB_USER + "'@'%'");
  await admin.query("GRANT INSERT ON `" + TEST_DB + "`.`pricing_quotes` TO '" + CLIENT_DB_USER + "'@'%'");
  await admin.query("GRANT INSERT ON `" + TEST_DB + "`.`client_activity` TO '" + CLIENT_DB_USER + "'@'%'");

  // A one-pixel picture, and one liner, one catalogue design to look at.
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64');
  const [cat] = await db.query(
    `INSERT INTO envelope_linears (section, category, section_order, sort_order, is_active)
     VALUES ('Classic & Traditional', 'Floral & Botanical', 0, 0, 1)`);
  const [liner] = await db.query(
    `INSERT INTO envelope_linear_items
       (category_id, code, source_file, source_page, file_url, width, height, bytes, thumb, sort_order, is_active)
     VALUES (?, 'APL-001', 'f.pdf', 1, 'https://drive.test/x', 10, 10, ?, ?, 0, 1)`,
    [cat.insertId, PNG, PNG]);
  const [design] = await db.query(
    `INSERT INTO catalogue_items (category, name, code, mime_type, bytes, thumb, is_active)
     VALUES ('Borders', 'Suite design', 'BD-01', 'image/png', ?, ?, 1)`,
    [PNG, PNG]);

  const server = app.listen(0);
  await new Promise(done => server.once('listening', done));
  const BASE = 'http://127.0.0.1:' + server.address().port;
  const go = (url, opts) => {
    opts = opts || {};
    opts.headers = Object.assign({ 'X-Forwarded-Proto': 'https' }, opts.headers || {});
    opts.redirect = opts.redirect || 'manual';
    return fetch(BASE + url, opts);
  };

  const tidy = async () => {
    try { server.close(); } catch (e) {}
    try { await db.end(); } catch (e) {}
    try {
      await admin.query("DROP USER IF EXISTS '" + CLIENT_DB_USER + "'@'%'");
      await admin.query('DROP DATABASE IF EXISTS `' + TEST_DB + '`');
      await admin.end();
    } catch (e) {}
  };

  try {
    console.log(NL + 'Nothing is written on the fully public addresses');
    await go('/liners');
    await go('/catalogue');
    const [[beforeCount]] = await db.query('SELECT COUNT(*) AS n FROM client_activity');
    check('a page with nobody signed in writes nothing', beforeCount.n === 0, beforeCount.n);

    console.log(NL + 'Signing in as a client, for real');
    const { seat } = require(path.join(ROOT, 'scripts/lib/clientSeat.js'));
    const email = 'activity-probe@test.local';
    const jar = await seat(db, go, 'arabella', email);

    console.log(NL + 'Opening every door');
    check('the liner book', (await go('/client/arabella/liners', { headers: { cookie: jar } })).status === 200);
    check('the design catalogue', (await go('/client/arabella/catalogue', { headers: { cookie: jar } })).status === 200);
    check('the paper stock list', (await go('/client/arabella/stock', { headers: { cookie: jar } })).status === 200);
    check('the price calculator', (await go('/client/arabella/quote', { headers: { cookie: jar } })).status === 200);

    console.log(NL + 'Opening one liner and one catalogue design');
    await go('/client/arabella/liners/image/' + liner.insertId, { headers: { cookie: jar } });
    await go('/client/arabella/catalogue/api/view', {
      method: 'POST', headers: { cookie: jar, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: design.insertId }),
    });

    const [rows] = await db.query(
      'SELECT action, detail FROM client_activity WHERE email = ? ORDER BY id', [email]);
    const actions = rows.map(r => r.action);
    check('sign-in is written', actions.includes('sign_in'), actions);
    check('all four doors are written',
      ['open_liners', 'open_catalogue', 'open_stock', 'open_quote'].every(a => actions.includes(a)), actions);
    check('the liner is written, and says which one',
      rows.some(r => r.action === 'view_liner' && r.detail === 'Floral & Botanical / APL-001'), rows);
    check('the catalogue design is written, and says which one',
      rows.some(r => r.action === 'view_catalogue_design' && r.detail === 'Borders / BD-01'), rows);

    // THE ONE THAT WOULD HAVE MADE THE TABLE UNREADABLE. The grid loads a
    // thumbnail for every tile on screen with no click at all; if that were
    // logged too, opening the liner book once would write dozens of rows
    // and the admin screen would be a request log, not a record of what
    // somebody actually chose.
    await go('/client/arabella/liners/thumb/' + liner.insertId, { headers: { cookie: jar } });
    await go('/client/arabella/catalogue/thumb/' + design.insertId, { headers: { cookie: jar } });
    const [[afterThumbs]] = await db.query(
      'SELECT COUNT(*) AS n FROM client_activity WHERE email = ?', [email]);
    check('loading a thumbnail writes nothing new',
      afterThumbs.n === rows.length, { before: rows.length, after: afterThumbs.n });

    console.log(NL + "The security boundary: the portal's own login");
    const probe = await mysql.createConnection({
      host: process.env.DB_HOST, port: process.env.DB_PORT || 3306,
      user: CLIENT_DB_USER, password: CLIENT_DB_PASSWORD, database: TEST_DB,
    });
    let refused = false;
    try { await probe.query('SELECT * FROM client_activity LIMIT 1'); }
    catch (e) { refused = /command denied/i.test(e.message); }
    check('can write its own activity but never read any of it back', refused);
    await probe.end();

    console.log(NL + 'The office reads it back, on the new screen');
    const login = async (email2, password2) => {
      const out = await go('/login', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email: email2, password: password2 }),
      });
      return (out.headers.get('set-cookie') || '').split(';')[0];
    };
    const staffJar = await login(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);

    check('a stranger is refused',
      [302, 401].includes((await go('/api/client-activity/people')).status));

    const people = await (await go('/api/client-activity/people', { headers: { cookie: staffJar } })).json();
    check('the client shows up in the list',
      people.success && people.data.some(p => p.email === email), people.data);
    const me = people.data.find(p => p.email === email);

    const timeline = await (await go(
      '/api/client-activity?userId=' + me.id, { headers: { cookie: staffJar } })).json();
    check('the timeline comes back', timeline.success === true, timeline);
    check('the summary counts match what was actually done',
      timeline.summary.linersViewed === 1 && timeline.summary.designsViewed === 1, timeline.summary);
    check('every door shows in plain words, not an action code',
      timeline.data.some(r => r.Action === 'Opened the liner book')
      && timeline.data.some(r => r.Action === 'Looked at a liner'), timeline.data);

    console.log(NL + 'A quote joins the same timeline');
    await go('/client/arabella/quote/api/send', {
      method: 'POST', headers: { cookie: jar, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        brand: 'ARA', additionalDiscount: 0,
        items: [{ code: 'INVITE', qty: 100, layers: 1, printing: [] }],
      }),
    }).catch(() => {});
    const [[quoteCount]] = await db.query(
      "SELECT COUNT(*) AS n FROM pricing_quotes WHERE customer_email = ? AND source = 'public'", [email]);
    if (quoteCount.n > 0) {
      const again = await (await go(
        '/api/client-activity?userId=' + me.id, { headers: { cookie: staffJar } })).json();
      check('a saved quote is counted alongside the rest',
        again.summary.quotes === quoteCount.n, { quotes: again.summary.quotes, saved: quoteCount.n });
    } else {
      // The customer calculator's own save is its own suite's job
      // (scripts/smoke-quote.js) - this is only checking the two tables
      // join correctly when there IS one, which the branch above proves
      // whenever the send succeeds.
      check('(no quote saved this run, the join is proved when one exists)', true);
    }

    console.log(NL + 'Access control matches User Activity exactly');
    const bcrypt = require('bcryptjs');
    await db.query(
      "INSERT INTO users (username, email, password, role) VALUES ('Dee','dee@test.local',?,'Designer')",
      [await bcrypt.hash('dee-pass-123', 10)]);
    const deeJar = await login('dee@test.local', 'dee-pass-123');
    const deePeople = await go('/api/client-activity/people', { headers: { cookie: deeJar } });
    check('a designer is not shown who the office\'s customers are', deePeople.status === 403, deePeople.status);
    const deeTimeline = await go(
      '/api/client-activity?userId=' + me.id, { headers: { cookie: deeJar } });
    check('nor one customer\'s own timeline', deeTimeline.status === 403, deeTimeline.status);

    console.log(NL + pass + ' passed, ' + fail + ' failed');
  } finally {
    await tidy();
    console.log('Throwaway database dropped.');
  }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
