/**
 * THE FONT ROOM, ON A SCREEN.
 *
 *   node scripts/browse-fontroom.js
 *
 * scripts/smoke-catalogue.js proves what the routes hand over. This proves
 * the part a customer touches, and in particular the three things the room's
 * movement exists to serve:
 *
 *   THE PAGE ALREADY OPEN STAYS UP while the next one is fetched. The scans
 *   are about 400KB; pointing the visible picture straight at the next
 *   source blanks the frame, and an empty frame reads as a fault rather than
 *   as a download.
 *
 *   ONE PICTURE, RE-POINTED. Replacing the element is what emptied the frame
 *   in the first place, so there must still be exactly one.
 *
 *   A BUTTON ONLY APPEARS WITH SOMEWHERE TO GO. The PDFs are 8 to 152MB and
 *   live in Drive; until a link is set the download is left out rather than
 *   offered dead.
 *
 * Builds its own throwaway database and its own pages. Never live.
 */
require('dotenv').config();
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const mysql = require('mysql2/promise');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TEST_DB = 'arabella_fontroom_browse';
const LIVE_DB = process.env.DB_NAME;

process.env.DB_NAME = TEST_DB;
process.env.ADMIN_EMAIL = 'probe@test.local';
process.env.ADMIN_PASSWORD = 'probe-pass-123';
process.env.PORT = '0';
// The portal's restricted login belongs to the LIVE server and a developer's
// .env carries it. Emptied rather than deleted: dotenv fills in a variable
// that is MISSING, so deleting it would hand the live login straight back.
process.env.CLIENT_DB_USER = '';
process.env.CLIENT_DB_PASSWORD = '';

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

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find(p => fs.existsSync(p));

// A page of "type", one pixel of it. The room is being driven, not read.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra === undefined ? '' : '  ->  ' + JSON.stringify(extra))); }
};
const NL = String.fromCharCode(10);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  s.on('error', rej);
});

(async () => {
  if (!CHROME) throw new Error('Chrome not found.');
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

  // Two shelves with pages on them, and a third left empty on purpose.
  // Serif is deliberately taller than one screen: a reel that fetches all
  // of its pages at once looks fine with three.
  const shelfPages = { Serif: 12, Script: 2, 'Sans Serif': 0 };
  let order = 0;
  for (const [shelf, n] of Object.entries(shelfPages)) {
    for (let i = 1; i <= n; i++) {
      await db.query(
        `INSERT INTO catalogue_items
           (category, sub_category, name, code, file_name, mime_type, bytes, thumb, sort_order, is_active)
         VALUES ('Fonts', ?, ?, '', ?, 'image/jpeg', ?, ?, ?, 1)`,
        [shelf, shelf + ' / Page ' + i, shelf + '.pdf:' + i, PNG, PNG, order++]);
    }
  }
  // Serif has a catalogue to take away; Script does not, and must still be
  // browsable without a dead button on it.
  await db.query(
    "UPDATE font_library SET pdf_url = 'https://example.test/library.pdf', count_text = '497 fonts in all' WHERE shelf = 'library'");
  await db.query(
    "UPDATE font_library SET pdf_url = 'https://example.test/serif.pdf', count_text = '194 fonts' WHERE shelf = 'serif'");

  const port = await freePort();
  const server = app.listen(port);
  const BASE = 'http://127.0.0.1:' + port;

  const { seat } = require(path.join(ROOT, 'scripts/lib/clientSeat.js'));
  const jar = await seat(db, (u, o) => fetch(BASE + u, o), 'arabella');

  const dbg = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fontroom-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + dbg,
    '--user-data-dir=' + profile, '--no-first-run', '--window-size=1500,1000',
    '--hide-scrollbars', 'about:blank',
  ], { stdio: 'ignore' });

  let ws, id = 0;
  const waiting = new Map();
  const errors = [];

  const tidy = async () => {
    try { ws && ws.close(); } catch (e) {}
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
    try { server.close(); } catch (e) {}
    try { await db.end(); } catch (e) {}
    try {
      await admin.query('DROP DATABASE IF EXISTS `' + TEST_DB + '`');
      await admin.end();
    } catch (e) {}
  };

  try {
    let targets;
    for (let i = 0; i < 60; i++) {
      try {
        targets = await fetch('http://127.0.0.1:' + dbg + '/json/list').then(r => r.json());
        if (targets.some(t => t.webSocketDebuggerUrl)) break;
      } catch (e) { /* not up yet */ }
      await sleep(250);
    }
    ws = new WebSocket(targets.find(t => t.webSocketDebuggerUrl).webSocketDebuggerUrl);
    await new Promise(r => { ws.onopen = r; });
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push(msg.params.args.map(a => a.value || a.description || '').join(' '));
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        errors.push('UNCAUGHT: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
      }
    };
    const send = (method, params) => new Promise(res => {
      const n = ++id; waiting.set(n, res);
      ws.send(JSON.stringify({ id: n, method, params: params || {} }));
    });
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate',
        { expression: expr, returnByValue: true, awaitPromise: true });
      return r.result && r.result.result && r.result.result.value;
    };

    await send('Runtime.enable');
    await send('Page.enable');
    // The cookie the seat was given, so the room opens as a customer's.
    await send('Network.enable');
    const [name, value] = jar.split('=');
    await send('Network.setCookie', {
      name, value, domain: '127.0.0.1', path: '/',
    });

    await send('Page.navigate', { url: BASE + '/client/arabella/catalogue' });
    for (let i = 0; i < 80; i++) {
      if (await ev("typeof fr_pick === 'function' && !!(window.c_items || []).length").catch(() => false)) break;
      await sleep(250);
    }
    errors.length = 0;

    // ──────────────────────────────────────────────
    console.log(NL + 'Opening the font room');
    await ev("c_pickCat('Fonts')");
    await sleep(1500);
    check('the grid steps aside',
      await ev("document.getElementById('c_grid').style.display === 'none'"));
    check('the four shelves are offered',
      (await ev("document.querySelectorAll('.fr-chip').length")) === 4);
    check('and the first one is open at its first page',
      (await ev("document.querySelectorAll('.fr-sheet').length")) === 12
      && /^1 \/ 12/.test(await ev("document.getElementById('fr_where').textContent")),
      await ev("document.getElementById('fr_where').textContent"));
    // The rail counts faces where the office has counted them, pages where
    // they have not - and here only two shelves carry a figure.
    check('the rail falls back to pages when a shelf has no figure',
      (await ev("[].slice.call(document.querySelectorAll('.cat')).filter(function(b){return /FONTS/i.test(b.textContent)})[0].textContent.replace(/\\D/g,'')")) === '14',
      await ev("[].slice.call(document.querySelectorAll('.cat')).filter(function(b){return /FONTS/i.test(b.textContent)})[0].textContent"));

    // ── ONE SCROLL, NOT FORTY CLICKS ──
    //
    // The client's words: "instead of click on the arrow again and again to
    // move to next page, cant we have one full pdf that we can just scroll".
    // So the whole shelf is laid out at once - and the only way that is
    // affordable is for the browser to fetch each page as it nears it.
    console.log(NL + 'The whole shelf, in one scroll');
    check('every page of the shelf is there to scroll through',
      (await ev("document.querySelectorAll('.fr-sheet img').length")) === 12);
    check('each one is fetched only as it comes near',
      await ev("[].slice.call(document.querySelectorAll('.fr-sheet img'))"
        + ".every(function(i){return i.getAttribute('loading') === 'lazy';})"));
    // THE NUMBER THAT MATTERS: the last page of a 73-page shelf must not be
    // on the wire while somebody is reading the first.
    const loadedAtFirst = await ev(
      "[].slice.call(document.querySelectorAll('.fr-sheet img'))"
      + ".filter(function(i){return i.complete && i.naturalWidth > 0;}).length");
    check('so the pages far down have not been fetched yet',
      loadedAtFirst < 12, { loaded: loadedAtFirst, of: 12 });

    console.log(NL + 'The counter follows the reader');
    await ev("document.getElementById('fr_sheet_7').scrollIntoView({block:'center'})");
    await sleep(900);
    check('scrolling to the eighth page says so',
      /^8 \/ 12/.test(await ev("document.getElementById('fr_where').textContent")),
      await ev("document.getElementById('fr_where').textContent"));
    check('and the bar came with it',
      (await ev("getComputedStyle(document.querySelector('.fr-bar')).position")) === 'sticky');
    // The arrows still work for somebody who wants them - they scroll now
    // rather than swapping a picture.
    await ev('fr_step(1)');
    await sleep(900);
    check('the arrow still moves a page on',
      /^9 \/ 12/.test(await ev("document.getElementById('fr_where').textContent")),
      await ev("document.getElementById('fr_where').textContent"));

    console.log(NL + 'The downloads');
    check('the whole library has somewhere to go',
      await ev("!document.getElementById('fr_all').hidden"));
    check('under its own name',
      /Arabella Papers Font Library/i.test(
        await ev("document.getElementById('fr_allname').textContent")),
      await ev("document.getElementById('fr_allname').textContent"));
    check('and this shelf has its own catalogue',
      await ev("!document.getElementById('fr_dl').hidden"));

    // THE BUTTON THAT READ AS EMPTY. It used to fill from the left while the
    // writing went dark at once, so for a third of a second the unfilled
    // half carried dark text on dark. The fill is even now and the writing
    // waits for it, which is a thing about CSS rather than about the DOM -
    // so the rule itself is what is checked.
    const look = await ev(
      "(function(){var c=getComputedStyle(document.getElementById('fr_dl'));"
      + "var b=getComputedStyle(document.getElementById('fr_dl'),'::before');"
      + "return { fill: b.backgroundImage, even: b.opacity, wait: c.transitionDelay };})()");
    check('the catalogue button fills evenly, not from one side',
      /gradient/.test(look.fill || '') && look.even === '0', look);
    check('and its writing waits for the gold',
      parseFloat(look.wait) > 0, look.wait);

    console.log(NL + 'A shelf with no file is still browsable');
    await ev("fr_pick('Script')");
    await sleep(1400);
    check('it opens', (await ev("document.querySelector('.fr-chip.on span').textContent")) === 'Script');
    check('at its first page',
      /^1 \/ 2/.test(await ev("document.getElementById('fr_where').textContent")));
    // Offering a download that goes nowhere is worse than offering none.
    check('and its download is left out, not left dead',
      await ev("document.getElementById('fr_dl').hidden === true"));

    console.log(NL + 'A shelf with no pages says so');
    await ev("fr_pick('Sans Serif')");
    await sleep(900);
    check('the frame explains itself',
      /not been put up/i.test(await ev("document.getElementById('fr_none').textContent")),
      await ev("document.getElementById('fr_none').textContent"));
    check('and no empty sheets are left behind',
      (await ev("document.querySelectorAll('.fr-sheet').length")) === 0);

    // ── THE DAY THIS SHIPS ──
    //
    // The code goes live before the pages are re-imported, so for a while
    // the live database has font pages with no shelf on them. The room must
    // not open over them: four headings above nothing, with 82 pages hidden
    // behind it, is a worse page than the grid that was there before.
    console.log(NL + 'A database that has not been re-imported yet');
    await db.query("UPDATE catalogue_items SET sub_category = NULL WHERE category = 'Fonts'");
    await send('Page.navigate', { url: BASE + '/client/arabella/catalogue' });
    for (let i = 0; i < 60; i++) {
      if (await ev("typeof fr_pick === 'function' && !!(window.c_items||[]).length").catch(() => false)) break;
      await sleep(250);
    }
    await ev("c_pickCat('Fonts')");
    await sleep(1200);
    check('Fonts stays the grid it has always been',
      await ev("document.getElementById('c_fontroom').hidden === true")
      && await ev("document.getElementById('c_grid').style.display !== 'none'"));
    check('and the pages are still on the page',
      (await ev("document.querySelectorAll('#c_grid .tile').length")) === 14,
      await ev("document.querySelectorAll('#c_grid .tile').length"));

    console.log(NL + 'Nothing shouted');
    check('no console errors on the page', errors.length === 0, errors.slice(0, 3));

    console.log(NL + pass + ' passed, ' + fail + ' failed');
  } finally {
    await tidy();
    console.log('Throwaway database dropped, browser closed.');
  }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
