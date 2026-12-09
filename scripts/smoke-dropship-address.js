/**
 * DROPSHIP ADDRESS, FROM THE PUNCH TO EVERY BOARD.
 *
 *   node scripts/smoke-dropship-address.js
 *
 * Asked for by name: "order punch karte time dropship adress ka option
 * chahiye... agar maanlo mene punch order me fill nhi kiya adress toh mai
 * usko aage kisi bhi stage se bahar saku" - the address is optional at the
 * punch, and fillable or correctable from any later stage: the Orders
 * Dashboard correction box, Till Approval, Production and Dispatch.
 *
 * Builds its own throwaway database. Never live.
 */
require('dotenv').config();
const path = require('path');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '..');
const TEST_DB = 'arabella_dropship_probe';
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

  const punch = async (over) => {
    const form = new FormData();
    const body = Object.assign({
      email: 'probe@test.local', punchedBy: 'India Team',
      dealer: 'Dealer One', client: 'Client One',
      remarks: 'Probe order', designer: 'Rakesh', designTime: '1 Hour',
      urgent: 'No',
    }, over || {});
    for (const [k, v] of Object.entries(body)) if (v !== undefined) form.append(k, v);
    const r = await go('/api/orders', { method: 'POST', headers: { cookie: jar }, body: form });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const addressOf = async (orderId) => {
    const [[row]] = await db.query(
      'SELECT dropship_address FROM orders WHERE order_id = ?', [orderId]);
    return row && row.dropship_address;
  };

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
    console.log(NL + 'The punch');
    const withAddr = await punch({ dropshipAddress: '221B Baker Street, London' });
    check('an order can be punched with an address',
      withAddr.status === 200 && withAddr.json.success, withAddr);
    check('and it is written',
      await addressOf(withAddr.json.orderId) === '221B Baker Street, London');

    const noAddr = await punch({});
    check('and an order can be punched with none at all',
      noAddr.status === 200 && noAddr.json.success, noAddr);
    check('leaving the column blank',
      await addressOf(noAddr.json.orderId) === null,
      await addressOf(noAddr.json.orderId));

    console.log(NL + 'It is on the Orders list the moment it is taken');
    const list = await (await go('/api/orders', { headers: { cookie: jar } })).json();
    const mine = list.data.find(o => o.ID === withAddr.json.orderId);
    check('the order list carries it',
      mine && mine.Dropship_Address === '221B Baker Street, London', mine);

    // ── ORDERS DASHBOARD CORRECTION BOX ──
    console.log(NL + 'Fillable from the Orders Dashboard correction box, even when punched blank');
    const correct = async (orderId, over) => {
      const form = new FormData();
      const body = Object.assign({
        dealerName: 'Dealer One', clientName: 'Client One',
        designerName: 'Rakesh', designTime: '1 Hour', remark: 'Probe order',
      }, over || {});
      for (const [k, v] of Object.entries(body)) if (v !== undefined) form.append(k, v);
      const r = await go('/api/orders/' + orderId + '/edit',
        { method: 'PUT', headers: { cookie: jar }, body: form });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const filledLater = await correct(noAddr.json.orderId,
      { dropshipAddress: '9 Downing Close, Leeds' });
    check('the correction is accepted',
      filledLater.status === 200 && filledLater.json.success, filledLater);
    check('and the address that was never given at punch is now there',
      await addressOf(noAddr.json.orderId) === '9 Downing Close, Leeds');

    console.log(NL + 'And editable there too, on an order that already had one');
    const corrected = await correct(withAddr.json.orderId,
      { dropshipAddress: '10 Downing Street, London' });
    check('the correction is accepted', corrected.status === 200 && corrected.json.success);
    check('and the address is replaced, not appended to',
      await addressOf(withAddr.json.orderId) === '10 Downing Street, London');

    console.log(NL + 'Clearing it is possible too');
    const cleared = await correct(withAddr.json.orderId, { dropshipAddress: '' });
    check('an empty answer is accepted', cleared.status === 200 && cleared.json.success);
    check('and the column goes back to blank',
      await addressOf(withAddr.json.orderId) === null);

    // Put it back for the later stages.
    await correct(withAddr.json.orderId, { dropshipAddress: '10 Downing Street, London' });

    // ── TILL APPROVAL ──
    // A second order, punched with no address, so this stage's own fill-in is
    // the only reason it ever gets one - the first order already has one from
    // the correction box above.
    const taOrder = await punch({});
    console.log(NL + 'Fillable from Till Approval');
    // Till Approval only shows an order that has been through at least one
    // design revision and holds a proofing/approval answer - stamped directly
    // rather than walked there through the designer's own box.
    await db.query(
      `UPDATE orders SET no_of_design_revision = 1, design_status = 'Proofing Done'
        WHERE order_id = ?`, [taOrder.json.orderId]);
    const taList = await (await go('/api/dashboards/till-approval', { headers: { cookie: jar } })).json();
    const taRow = taList.data.find(o => o.ID === taOrder.json.orderId);
    check('the order reaches the Till Approval board', !!taRow, taList.data.map(o => o.ID));
    check('carrying whatever address it already has (none, here)',
      taRow && taRow.Dropship_Address === '', taRow);

    const taSave = async (orderId, over) => {
      const form = new FormData();
      const body = Object.assign({
        // Modification Needed, not Proofing Done: the vector-file gate on
        // Proofing Done is a different feature's rule and has nothing to do
        // with the address this is testing.
        approvalStatus: 'Modification Needed', remark: 'Probe approval',
        userEmail: process.env.ADMIN_EMAIL,
      }, over || {});
      for (const [k, v] of Object.entries(body)) if (v !== undefined) form.append(k, v);
      const r = await go('/api/dashboards/till-approval/' + orderId,
        { method: 'PUT', headers: { cookie: jar }, body: form });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const taFilled = await taSave(taOrder.json.orderId,
      { dropshipAddress: '1 Infinite Loop, Cupertino' });
    check('Till Approval accepts the address',
      taFilled.status === 200 && taFilled.json.success, taFilled);
    check('and it is written, though punch never gave one',
      await addressOf(taOrder.json.orderId) === '1 Infinite Loop, Cupertino');

    console.log(NL + 'The "process file printed" checkbox');
    const printedOf = async (orderId) => {
      const [[row]] = await db.query(
        'SELECT process_file_printed FROM orders WHERE order_id = ?', [orderId]);
      return !!(row && row.process_file_printed);
    };
    check('starts unticked', !(await printedOf(taOrder.json.orderId)));
    const ticked = await taSave(taOrder.json.orderId, { processFilePrinted: '1' });
    check('ticking it is accepted', ticked.status === 200 && ticked.json.success, ticked);
    check('and it is saved', await printedOf(taOrder.json.orderId) === true);
    const unticked = await taSave(taOrder.json.orderId, { processFilePrinted: '0' });
    check('unticking it is accepted', unticked.status === 200 && unticked.json.success, unticked);
    check('and it actually clears, not just stays however it was',
      await printedOf(taOrder.json.orderId) === false);

    // ── PRODUCTION ──
    console.log(NL + 'Editable from Production');
    await db.query(
      `UPDATE orders SET design_approval_status_from_client = 'Final Approval For Production'
        WHERE order_id = ?`, [taOrder.json.orderId]);
    const prodList = await (await go('/api/dashboards/production', { headers: { cookie: jar } })).json();
    const prodRow = prodList.data.find(o => o.ID === taOrder.json.orderId);
    check('the order reaches the Production board', !!prodRow, prodList.data.map(o => o.ID));
    check('carrying what Till Approval just wrote',
      prodRow && prodRow.Dropship_Address === '1 Infinite Loop, Cupertino', prodRow);

    const prodSave = async (orderId, body) => {
      const r = await go('/api/dashboards/production/' + orderId, {
        method: 'PUT', headers: { cookie: jar, 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ userEmail: process.env.ADMIN_EMAIL }, body)),
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const prodChanged = await prodSave(taOrder.json.orderId,
      { Dropship_Address: '2 Pine Street, Seattle' });
    check('Production accepts the correction',
      prodChanged.status === 200 && prodChanged.json.success, prodChanged);
    check('and it overwrites what was there',
      await addressOf(taOrder.json.orderId) === '2 Pine Street, Seattle');

    // ── DISPATCH ──
    console.log(NL + 'Editable from Dispatch');
    await db.query(`UPDATE orders SET status_4 = 'Ready' WHERE order_id = ?`, [taOrder.json.orderId]);
    const dispList = await (await go('/api/dashboards/dispatch', { headers: { cookie: jar } })).json();
    const dispRow = dispList.data.find(o => o.ID === taOrder.json.orderId);
    check('the order reaches the Dispatch board', !!dispRow, dispList.data.map(o => o.ID));
    check('carrying what Production just wrote',
      dispRow && dispRow.Dropship_Address === '2 Pine Street, Seattle', dispRow);

    const dispSave = async (orderId, body) => {
      const r = await go('/api/dashboards/dispatch/' + orderId, {
        method: 'PUT', headers: { cookie: jar, 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({
          courier: 'DHL', docket: 'DOCK123', userEmail: process.env.ADMIN_EMAIL,
        }, body)),
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const dispChanged = await dispSave(taOrder.json.orderId,
      { dropshipAddress: '3 Elm Avenue, Boston' });
    check('Dispatch accepts the correction',
      dispChanged.status === 200 && dispChanged.json.success, dispChanged);
    check('and it overwrites what was there',
      await addressOf(taOrder.json.orderId) === '3 Elm Avenue, Boston');

    // ── THE EJS BOXES THEMSELVES OFFER IT ──
    console.log(NL + 'Every box actually asks for it');
    const fs = require('fs');
    const has = (file, needle) =>
      fs.readFileSync(path.join(ROOT, file), 'utf8').includes(needle);
    check('the punch form has the field',
      has('views/views/dashboard.ejs', 'punchDropshipAddress'));
    check('the Orders Dashboard correction box has it',
      has('views/views/dashboard.ejs', 'ed_DropshipAddress'));
    check('the Till Approval box has it',
      has('views/views/tillApproval.ejs', 'ta_dropshipAddress'));
    check('and the process-file-printed checkbox',
      has('views/views/tillApproval.ejs', 'ta_processFilePrinted'));
    check('the Production box has it',
      has('views/views/productionBD.ejs', 'Dropship_Address'));
    check('the Dispatch box has it',
      has('views/views/dispatchBD.ejs', 'dsp_dropshipAddress'));

    console.log(NL + pass + ' passed, ' + fail + ' failed');
  } finally {
    await tidy();
    console.log('Throwaway database dropped.');
  }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
