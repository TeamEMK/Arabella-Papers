/**
 * THE PUBLIC LINER BOOK, IN A REAL BROWSER AND WITH NO LOGIN.
 *
 *   node scripts/browse-linears-public.js
 *
 * The point is not only that it draws: it is that a stranger sees the liners
 * and NOTHING ELSE, and that nothing hidden reaches them.
 *
 * Builds and tags its own throwaway database. Never live.
 */
require('dotenv').config();
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const mysql = require('mysql2/promise');
const { PREFIX } = require('../utils/linerCode');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TEST_DB = process.env.ENVLIN_DB || 'arabella_linears_public';
const LIVE_DB = process.env.DB_NAME;
const SOURCE = process.env.LINER_PDFS || 'C:\\Users\\user\\Downloads\\Liners\\untitled folder';

process.env.DB_NAME = TEST_DB;
process.env.ADMIN_EMAIL = 'probe@test.local';
process.env.ADMIN_PASSWORD = 'probe-pass-123';
process.env.PORT = '0';
// The portal's restricted login belongs to the LIVE server, and a developer's
// .env carries it. This suite builds its own throwaway database where that
// user does not exist, so the variables are cleared and the portal falls back
// to the pool this suite did set up - see config/clientDb.js.
// Emptied rather than deleted: dotenv fills in a variable that is MISSING
// from the environment, and a helper that calls dotenv.config() again would
// hand the live login straight back - which is exactly what happened the
// first time this was written.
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
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
].find(p => fs.existsSync(p));

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra === undefined ? '' : '  ->  ' + JSON.stringify(extra))); }
};
const NL = String.fromCharCode(10);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

(async () => {
  if (!CHROME) throw new Error('Chrome not found.');
  if (!LIVE_DB || LIVE_DB === TEST_DB) throw new Error('refusing to run against DB_NAME');
  if (!fs.existsSync(SOURCE)) throw new Error('no liner PDFs at ' + SOURCE);

  const admin = await mysql.createConnection({
    host: process.env.DB_HOST, port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  });
  await admin.query('DROP DATABASE IF EXISTS `' + TEST_DB + '`');
  await admin.query('CREATE DATABASE `' + TEST_DB + '` CHARACTER SET utf8mb4');

  const app = require(path.join(ROOT, 'server.js'));
  await require(path.join(ROOT, 'config/initDb.js')).ensureSchema();
  const db = require(path.join(ROOT, 'config/db.js'));

  console.log('Importing the real PDFs into ' + TEST_DB + ' (slow, once)...');
  const imp = spawnSync('python', [
    path.join(ROOT, 'scripts/import-envelope-linears.py'), SOURCE,
    '--confirm', '--no-upload', '--db', TEST_DB,
  ], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (imp.status !== 0) throw new Error('import failed: ' + (imp.stderr || '').slice(0, 400));
  const tag = spawnSync('node', [
    path.join(ROOT, 'scripts/tag-envelope-linears.js'), '--write', '--db', TEST_DB,
  ], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (tag.status !== 0) throw new Error('tagging failed: ' + (tag.stderr || '').slice(0, 400));

  // Something hidden, to prove hidden means hidden out here.
  const [[secret]] = await db.query(
    `SELECT i.id, i.code, c.id AS cat FROM envelope_linear_items i
       JOIN envelope_linears c ON c.id = i.category_id
      WHERE c.category = 'Chinoiserie' ORDER BY i.sort_order LIMIT 1`);
  await db.query('UPDATE envelope_linear_items SET is_active = 0 WHERE id = ?', [secret.id]);
  const [[closedCat]] = await db.query(
    "SELECT id, category FROM envelope_linears WHERE category = 'Playful & Whimsical'");
  await db.query('UPDATE envelope_linears SET is_active = 0 WHERE id = ?', [closedCat.id]);
  const [[hiddenInClosed]] = await db.query(
    'SELECT id FROM envelope_linear_items WHERE category_id = ? LIMIT 1', [closedCat.id]);

  const port = await freePort();
  const server = app.listen(port);
  const BASE = 'http://127.0.0.1:' + port;

  const dbg = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'linpub-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + dbg,
    '--user-data-dir=' + profile, '--no-first-run', '--window-size=1500,950',
    'about:blank',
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
    // ── Before the browser: what answers to a stranger with a URL ──
    console.log(NL + 'With no session at all');
    const bare = (u) => fetch(BASE + u, { redirect: 'manual' });
    // A seat in the portal, taken before anything is read: the book and
    // everything under it live inside the client portal now, so the only
    // way to ask it anything is to be somebody.
    const { seat } = require(path.join(ROOT, 'scripts/lib/clientSeat.js'));
    const jar = await seat(db, (u, o) => fetch(BASE + u, o), 'arabella');
    // Same paths as before, under the room's own address.
    const inRoom = (u) => fetch(BASE + '/client/arabella' + u,
      { headers: { cookie: jar }, redirect: 'manual' });
    // THE BOOK IS A ROOM IN THE CLIENT PORTAL NOW. The office gives out one
    // link; /liners sends whoever holds the old one - and it is in a chat
    // and was read out over a telephone - to the door of the new one.
    const moved0 = await bare('/liners');
    check('the old address points into the portal',
      moved0.status === 302 && moved0.headers.get('location') === '/client/arabella/liners',
      moved0.status + ' -> ' + moved0.headers.get('location'));
    const shut = await bare('/client/arabella/liners');
    check('and the room turns a stranger away',
      shut.status === 302 && shut.headers.get('location') === '/client/arabella',
      shut.status + ' -> ' + shut.headers.get('location'));
    // And what the page used to ask for is shut with it. The room inside
    // the portal asks its OWN address - /client/<brand>/liners/api/board -
    // so nothing here needs the old one open.
    check('the shelf it used to read is shut too',
      (await bare('/liners/api/board')).status === 404);
    check('and so is the search', (await bare('/liners/api/search?q=blue')).status === 404);
    // The first spelling was sent in a chat before the word was corrected.
    // It is no longer a page - it points at the one that is.
    const moved = await bare('/linears');
    check('the old spelling points at the new one',
      moved.status === 301 && moved.headers.get('location') === '/liners',
      moved.status + ' -> ' + moved.headers.get('location'));
    const movedApi = await bare('/linears/api/board');
    check('and so does everything under it',
      movedApi.status === 301 && movedApi.headers.get('location') === '/liners/api/board',
      movedApi.status + ' -> ' + movedApi.headers.get('location'));
    // The portal's own routes must stay shut to the same stranger.
    const portal = await bare('/api/envelope-linears/board');
    check('the staff version is still shut', [302, 401, 403].includes(portal.status), portal.status);
    const manage = await fetch(BASE + '/api/envelope-linears', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ section: 'X', category: 'Y' }), redirect: 'manual',
    });
    check('and nobody can add a category from outside',
      [302, 401, 403].includes(manage.status), manage.status);

    console.log(NL + 'Hidden means hidden');
    const hiddenPic = await inRoom('/liners/thumb/' + secret.id);
    check('a hidden design serves no picture', hiddenPic.status === 404, hiddenPic.status);
    const hiddenFull = await inRoom('/liners/image/' + secret.id);
    check('nor a full-size one', hiddenFull.status === 404, hiddenFull.status);
    const inClosed = await inRoom('/liners/thumb/' + hiddenInClosed.id);
    check('a design in a closed category serves nothing either',
      inClosed.status === 404, inClosed.status);
    const board = await (await inRoom('/liners/api/board')).json();
    check('the closed category is not even listed',
      !board.sections.some(s => s.items.some(i => i.category === 'Playful & Whimsical')));
    const chin = board.sections
      .flatMap(s => s.items).find(i => i.category === 'Chinoiserie');
    check('and the count drops by the one taken down', chin && chin.count === 14, chin);

    // Nothing about the business may ride along in the reply.
    const cat = await (await inRoom('/liners/api/category/' + secret.cat)).json();
    const asText = JSON.stringify(cat);
    check('the reply carries no tags, no file names, no internals',
      !/tags|source_file|sourceFile|file_url/.test(asText), asText.slice(0, 200));

    // ── Now the page, in a browser ──
    let targets;
    for (let i = 0; i < 60; i++) {
      try {
        targets = await fetch('http://127.0.0.1:' + dbg + '/json/list').then(r => r.json());
        if (targets.some(t => t.webSocketDebuggerUrl)) break;
      } catch (e) {}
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
      const r = await send('Runtime.evaluate', {
        expression: expr, returnByValue: true, awaitPromise: true,
      });
      return r.result && r.result.result && r.result.result.value;
    };

    await send('Runtime.enable');
    await send('Page.enable');
    // The same seat, handed to the browser as a cookie. The portal's own
    // suite walks the sign-up and the code; this one is about the book.
    const [cname, cval] = jar.split('=');
    await send('Network.enable');
    await send('Network.setCookie', {
      name: cname, value: cval, domain: '127.0.0.1', path: '/',
    });
    await send('Page.navigate', { url: BASE + '/client/arabella/liners' });
    for (let i = 0; i < 80; i++) {
      if (await ev("!!document.querySelector('#field .piece')").catch(() => false)) break;
      await sleep(250);
    }
    errors.length = 0;

    console.log(NL + 'What a customer sees');
    check('the liners are on the page',
      (await ev("document.querySelectorAll('#field .piece').length")) > 0);
    check('with the categories beside them',
      (await ev("document.querySelectorAll('.cat').length")) > 15,
      await ev("document.querySelectorAll('.cat').length"));
    check('the closed category is not among them',
      !/Playful/.test(await ev("document.getElementById('rail').innerText")));
    for (let i = 0; i < 60; i++) {
      const left = await ev("[...document.querySelectorAll('#field .piece img')]"
        + ".filter(i=>!(i.complete&&i.naturalWidth>0)).length");
      if (left === 0) break;
      await sleep(250);
    }
    const pics = await ev("JSON.stringify([...document.querySelectorAll('#field .piece img')]"
      + ".map(i=>i.complete&&i.naturalWidth>0))").then(JSON.parse);
    check('and every picture really loads', pics.length > 0 && pics.every(Boolean),
      pics.filter(x => !x).length + ' of ' + pics.length + ' did not');
    const codeFormat = new RegExp('^' + PREFIX + '-\\d{3,}$');
    check('each is named by its own code',
      codeFormat.test(await ev("document.querySelector('#field .piece .cap b').innerText")),
      await ev("document.querySelector('#field .piece .cap b').innerText"));

    // Since 8 December a code no longer says which category a design is in
    // - one running number replaced the per-category prefix, at the
    // office's own instruction - so what a search finds has to be checked
    // against the database's own idea of the category now, not against a
    // prefix the code itself used to carry.
    const [floralCodes] = await db.query(
      `SELECT i.code FROM envelope_linear_items i
         JOIN envelope_linears c ON c.id = i.category_id
        WHERE c.category = 'Floral & Botanical' AND i.is_active = 1`);
    const floralSet = new Set(floralCodes.map(r => r.code));

    console.log(NL + 'Searching, from outside');
    await ev("var b=document.getElementById('q');b.value='blue flower';"
      + "b.dispatchEvent(new Event('input',{bubbles:true}));");
    for (let i = 0; i < 60; i++) {
      const note = await ev("document.getElementById('qnote').innerText");
      if (note && !/Looking/.test(note)) break;
      await sleep(200);
    }
    await sleep(400);
    const hits = await ev(
      "JSON.stringify([...document.querySelectorAll('#field .piece .cap b')].map(e=>e.innerText))")
      .then(JSON.parse);
    check('it finds the blue florals', hits.length > 0 && hits.every(c => floralSet.has(c)), hits);
    // Case-insensitive on purpose: the caption is uppercased in CSS and
    // innerText hands back what is RENDERED, not what is in the markup.
    const where = await ev("document.querySelector('#field .piece .cap').innerText");
    check('and says where each one lives', /floral/i.test(where || ''), where);

    console.log(NL + 'Looking one up by its own name');
    const typeIt = async (text) => {
      await ev("var b=document.getElementById('q');b.value=" + JSON.stringify(text)
        + ";b.dispatchEvent(new Event('input',{bubbles:true}));");
      for (let i = 0; i < 60; i++) {
        const note = await ev("document.getElementById('qnote').innerText");
        if (note && !/Looking/.test(note)) break;
        await sleep(200);
      }
      await sleep(350);
      return ev("JSON.stringify([...document.querySelectorAll('#field .piece .cap b')]"
        + ".map(e=>e.innerText))").then(JSON.parse);
    };
    // One real design from Toile & Scenic, picked at run time - its code is
    // whatever the catalogue happened to hand it, not a number this file can
    // know in advance any more.
    const [[toile]] = await db.query(
      `SELECT i.code FROM envelope_linear_items i
         JOIN envelope_linears c ON c.id = i.category_id
        WHERE c.category = 'Toile & Scenic' AND i.is_active = 1
        ORDER BY i.sort_order LIMIT 1`);
    // A fragment, not the whole code - but it has to keep a letter as well
    // as a digit, or looksLikeCode() does not read it as a name at all (see
    // utils/linerTags.js) and it falls to the word search instead, which
    // finds nothing. Dropping just the first character keeps one letter of
    // the prefix and the whole number, which is as far as a fragment can be
    // shortened now that there is no per-category prefix left to drop.
    const fragment = toile.code.slice(1);

    const one = await typeIt(toile.code);
    check('a whole code finds exactly that design',
      one.length === 1 && one[0] === toile.code, one);
    const tail = await typeIt(fragment);
    check('and a fragment of one finds it too, however it is typed',
      tail.length === 1 && tail[0] === toile.code, tail);
    // THE THING THIS CHANGE GAVE UP. "CT-FB" used to list every Floral &
    // Botanical design, because the prefix doubled as the category's own
    // name. A flat APL-### carries no category in it at all, so there is no
    // longer any prefix a dealer can type to browse a category by code -
    // the sidebar and the word search are what do that now. Proved here as
    // an absence rather than pretended away: the office's own prefix finds
    // the whole catalogue, not one shelf of it.
    // "APL-0" rather than the bare prefix: looksLikeCode needs a digit as
    // well as a letter, so the bare prefix alone is not read as a code at
    // all - it falls to the word search instead, and finds nothing, because
    // no design is tagged "apl". Typed with a digit, it reaches every design
    // whose number starts with a zero - hundreds of them, spread across
    // every category, which is the point being proved.
    const halfCode = await typeIt(PREFIX + '-0');
    check('a part-code with no category in it reaches outside Floral & Botanical too',
      halfCode.length > 1 && halfCode.some(c => !floralSet.has(c)),
      halfCode.slice(0, 6));
    const none = await typeIt('zzzqqq');
    check('and nonsense still finds nothing', none.length === 0, none);
    await ev('clearSeek();');
    await sleep(600);

    console.log(NL + 'No scrollbars, but it still scrolls');
    // Hidden, not disabled. The page has to be taller than the window for
    // this to mean anything, which it is with eighteen liners on it.
    check('the page is longer than the window',
      (await ev('document.documentElement.scrollHeight')) >
      (await ev('window.innerHeight')));
    // Asked of the STYLE, not of the window width. Headless Chrome draws
    // overlay scrollbars that take no width at all, so measuring the gap
    // between innerWidth and clientWidth passed just as happily with the
    // rule deleted - a check that proves nothing is worse than no check,
    // because it is believed.
    const barWidth = await ev(
      "getComputedStyle(document.documentElement, '::-webkit-scrollbar').width");
    const barStyle = await ev("getComputedStyle(document.documentElement).scrollbarWidth");
    check('the page scrollbar is styled away',
      barWidth === '0px' || barStyle === 'none', { barWidth, barStyle });
    const railBar = await ev(
      "getComputedStyle(document.querySelector('.rail'), '::-webkit-scrollbar').width");
    check('and so is the one down the side list', railBar === '0px', railBar);
    await ev('window.scrollTo(0, 400);');
    await sleep(300);
    check('the wheel still works', (await ev('window.scrollY')) > 0,
      await ev('window.scrollY'));
    await ev('window.scrollTo(0, 0);');

    console.log(NL + 'Opening one full size');
    await ev("document.querySelector('#field .piece').click();");
    for (let i = 0; i < 60; i++) {
      if (await ev("(function(){var i=document.getElementById('lbImg');"
        + "return !!i && i.complete && i.naturalWidth>0;})()").catch(() => false)) break;
      await sleep(200);
    }
    check('the picture opens', await ev("document.getElementById('lb').classList.contains('on')"));
    const big = await ev("JSON.stringify((function(){var i=document.getElementById('lbImg');"
      + "return {src:i.getAttribute('src'),w:i.naturalWidth};})())").then(JSON.parse);
    check('it is the full-size one, not the thumbnail',
      /\/liners\/image\/\d+$/.test(big.src || '') && big.w > 400, big);

    // The three things the office most wants a customer to know. They sit
    // outside #field, which is rewritten on every category and every search
    // - inside it they would vanish the moment anybody clicked anything.
    console.log(NL + 'What the office wants them to know');
    const offer = await ev("(document.querySelector('.offer')||{}).innerText || ''");
    check('all three promises are on the page',
      /Colour Options/i.test(offer) && /Customisation/i.test(offer)
      && /Printing Techniques/i.test(offer), (offer || '').slice(0, 120));
    check('the email is a link somebody can press, not just words',
      (await ev("!!document.querySelector('.offer a[href^=\"mailto:\"]')")));
    check('and it is the office address',
      /info@arabellapapers\.com/.test(
        await ev("(document.querySelector('.offer a[href^=\"mailto:\"]')||{}).href || ''")));
    // Opening a category must not take them away with it.
    await ev("openCat(document.querySelector('.cat').getAttribute('onclick')"
      + ".replace(/[^0-9]/g,''));");
    await sleep(900);
    check('they survive a category being opened',
      /Printing Techniques/i.test(
        await ev("(document.querySelector('.offer')||{}).innerText || ''")));

    console.log(NL + 'Nothing shouted');
    const noisy = errors.filter(l => l && !/favicon/i.test(l));
    check('no console errors on this page', noisy.length === 0, noisy.slice(0, 3));

    console.log(NL + pass + ' passed, ' + fail + ' failed');
  } finally {
    await tidy();
    console.log('Throwaway database dropped, browser closed.');
  }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
