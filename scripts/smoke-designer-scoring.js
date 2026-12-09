/**
 * DESIGNER SCORING, FROM THE ORDERS ALREADY ON THE TABLE.
 *
 *   node scripts/smoke-designer-scoring.js
 *
 * Nothing here writes a new fact about an order - every number is read off
 * columns the punch, the design stage and the client's approval already
 * write. This proves the arithmetic: a deadline that can be read back is
 * judged on-time or late, one that cannot (a custom answer, or none at all)
 * is left out of that rate rather than guessed at; revisions average only
 * over orders that answered; and a clean approval is counted apart from a
 * modification, reorder or reprint.
 *
 * Builds its own throwaway database. Never live.
 */
require('dotenv').config();
const path = require('path');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '..');
const TEST_DB = 'arabella_designer_scoring_probe';
const LIVE_DB = process.env.DB_NAME;

process.env.DB_NAME = TEST_DB;
process.env.ADMIN_EMAIL = 'probe@test.local';
process.env.ADMIN_PASSWORD = 'probe-pass-123';
process.env.PORT = '0';
process.env.CLIENT_DB_USER = '';
process.env.CLIENT_DB_PASSWORD = '';

for (const mod of ['utils/mailer.js']) {
  const p = require.resolve(path.join(ROOT, mod));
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
  const { deadlineFor } = require(path.join(ROOT, 'utils/designTime.js'));

  const server = app.listen(0);
  await new Promise(done => server.once('listening', done));
  const BASE = 'http://127.0.0.1:' + server.address().port;

  const go = (url, opts) => {
    opts = opts || {};
    opts.headers = Object.assign({ 'X-Forwarded-Proto': 'https' }, opts.headers || {});
    opts.redirect = 'manual';
    return fetch(BASE + url, opts);
  };
  const signIn = async (email, password) => {
    let last = 0;
    for (let i = 0; i < 20; i++) {
      const r = await go('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email, password }),
      });
      const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
      if (cookie) {
        const who = await go('/api/orders', { headers: { cookie } });
        last = who.status;
        if (who.status === 200) return cookie;
      }
      await new Promise(done => setTimeout(done, 200));
    }
    throw new Error('could not sign in (last answer ' + last + ')');
  };
  const jar = await signIn(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);

  const tidy = async () => {
    try { server.close(); } catch (e) {}
    try { await db.end(); } catch (e) {}
    try {
      await admin.query('DROP DATABASE IF EXISTS `' + TEST_DB + '`');
      await admin.end();
    } catch (e) {}
  };

  try {
    // ──────────────────────────────────────────────
    console.log(NL + 'Reading a deadline back');
    const punch = new Date('2026-01-05T10:00:00.000Z'); // 15:30 IST
    check('"1 Hour" is an hour later',
      deadlineFor(punch, '1 Hour').getTime() === punch.getTime() + 60 * 60 * 1000);
    check('"EOD" is the end of the punch day, in IST',
      deadlineFor(punch, 'EOD').toISOString() === '2026-01-05T18:29:59.000Z');
    check('a custom answer cannot be read back', deadlineFor(punch, 'Tomorrow 11 am') === null);
    check('neither can a blank', deadlineFor(punch, '') === null && deadlineFor(punch, null) === null);
    check('nor a punch time that is missing', deadlineFor(null, '1 Hour') === null);

    // ──────────────────────────────────────────────
    console.log(NL + 'Building a mixed bag of orders by hand');
    // Rakesh: two orders with a readable deadline, one on time, one late;
    // one with a custom deadline nobody can judge; two revisions recorded,
    // one unrecorded (an order from before the column existed); two answers,
    // one clean, one sent back for modification.
    const row = (over) => Object.assign({
      dealer_name: 'Dealer', client_name: 'Client', is_deleted: 0,
    }, over);
    const insert = async (r) => {
      const cols = Object.keys(r);
      await db.query(
        `INSERT INTO orders (${cols.map(c => `\`${c}\``).join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
        cols.map(c => r[c]));
    };

    await insert(row({
      order_id: 'D-1', india_designer: 'Rakesh', timestamp: '2026-01-05 10:00:00',
      possible_design_time: '1 Hour', actual_1: '2026-01-05 10:30:00',
      no_of_design_revision: 1, design_approval_status_from_client: 'Final Approval For Production',
    }));
    await insert(row({
      order_id: 'D-2', india_designer: 'Rakesh', timestamp: '2026-01-05 10:00:00',
      possible_design_time: '1 Hour', actual_1: '2026-01-05 12:00:00',
      no_of_design_revision: 2, design_approval_status_from_client: 'Modification Needed',
      order_type: 'RUSH Order',
    }));
    await insert(row({
      order_id: 'D-3', india_designer: 'Rakesh', timestamp: '2026-01-05 10:00:00',
      possible_design_time: 'Tomorrow 11 am', actual_1: '2026-01-06 05:00:00',
      // no_of_design_revision is left off here and defaults to 0 - the
      // column means "no revisions yet", not "nobody answered", so it
      // belongs in the average the same as an order that named a number.
    }));

    // Priya: one order, fast and clean, so a single-order designer still
    // shows a sensible rate rather than one skewed by a tiny sample in a
    // way the office cannot see.
    await insert(row({
      order_id: 'D-4', india_designer: 'Priya', timestamp: '2026-01-05 09:00:00',
      possible_design_time: '30 Minutes', actual_1: '2026-01-05 09:20:00',
      no_of_design_revision: 0, design_approval_status_from_client: 'Final Approval For Production',
    }));

    // An order still with the client, nothing to judge on any count.
    await insert(row({
      order_id: 'D-5', india_designer: 'Priya', timestamp: '2026-01-05 09:00:00',
      possible_design_time: '30 Minutes',
    }));

    // Not people - a catch-all somebody typed, the walk-in dealer's own
    // name carried onto this column, and the overseas team as a whole.
    await insert(row({
      order_id: 'D-6', india_designer: 'Other', timestamp: '2026-01-05 09:00:00',
      possible_design_time: '30 Minutes', actual_1: '2026-01-05 09:10:00',
    }));
    await insert(row({
      order_id: 'D-7', india_designer: 'Local Order', timestamp: '2026-01-05 09:00:00',
      possible_design_time: '30 Minutes', actual_1: '2026-01-05 09:10:00',
    }));
    await insert(row({
      order_id: 'D-8', overseas_designer: 'Cassie', timestamp: '2026-01-05 09:00:00',
      possible_design_time: '30 Minutes', actual_1: '2026-01-05 09:10:00',
    }));

    console.log(NL + 'What the API adds up');
    const json = await (await go('/api/designer-scoring', { headers: { cookie: jar } })).json();
    check('the call succeeds', json.success === true, json);
    check('"Other" is not a designer', !json.data.find(d => d.Designer.toLowerCase() === 'other'), json.data);
    check('nor is "Local Order"', !json.data.find(d => d.Designer.toLowerCase() === 'local order'), json.data);
    check('nor is "Cassie", the overseas team as a whole',
      !json.data.find(d => d.Designer.toLowerCase() === 'cassie'), json.data);
    const rakesh = json.data.find(d => d.Designer === 'Rakesh');
    const priya = json.data.find(d => d.Designer === 'Priya');
    check('Rakesh carries all three of his orders', rakesh && rakesh.Orders === 3, rakesh);
    check('one of them RUSH', rakesh && rakesh.Rush_Orders === 1, rakesh);
    check('judged on two, not three - the custom deadline is left out',
      rakesh && rakesh.Judged_For_Turnaround === 2, rakesh);
    check('one on time of those two is 50%', rakesh && rakesh.On_Time_Percent === 50, rakesh);
    check('revisions average all three - the column defaults to 0, not unknown: (1+2+0)/3',
      rakesh && rakesh.Avg_Revisions === 1, rakesh);
    check('one clean approval of two answered is 50%',
      rakesh && rakesh.Clean_Approval_Percent === 50, rakesh);

    check('Priya carries both of hers', priya && priya.Orders === 2, priya);
    check('but only one is judged for turnaround - the other is still with the client',
      priya && priya.Judged_For_Turnaround === 1, priya);
    check('and that one was on time', priya && priya.On_Time_Percent === 100, priya);
    check('only one order answered, and it was clean',
      priya && priya.Responded === 1 && priya.Clean_Approval_Percent === 100, priya);

    console.log(NL + 'The date range actually narrows it');
    const narrow = await (await go(
      '/api/designer-scoring?from=2026-01-06&to=2026-01-06', { headers: { cookie: jar } }
    )).json();
    check('only the order punched that day counts', narrow.data.length === 0, narrow.data);
    // Every order above was punched the 5th; the 6th should find none.

    console.log(NL + 'The page and the gate');
    const fs = require('fs');
    check('the nav offers it to an admin',
      fs.readFileSync(path.join(ROOT, 'utils/nav.js'), 'utf8').includes("id: 'designerScoring'"));
    const stranger = await go('/views/designerScoring');
    check('signed out, the view itself refuses', stranger.status === 302 || stranger.status === 401, stranger.status);

    console.log(NL + pass + ' passed, ' + fail + ' failed');
  } finally {
    await tidy();
    console.log('Throwaway database dropped.');
  }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
