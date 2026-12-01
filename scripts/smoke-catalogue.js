/**
 * Drives the design catalogue: the admin half behind a login, the public
 * half with none, and the line between them.
 *
 * The check that matters most is that a hidden design does not travel to the
 * browser at all - 'not displayed' is not hidden when the reply is one
 * right-click away.
 */
require('dotenv').config();
const path = require('path');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '..');
const TEST_DB = 'arabella_catalogue_probe';
const LIVE_DB = process.env.DB_NAME;

process.env.DB_NAME = TEST_DB;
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

process.env.VERCEL = '1';
process.env.ADMIN_EMAIL = 'probe@test.local';
process.env.ADMIN_PASSWORD = 'probe-pass-123';

// SMTP stubbed, and every letter kept, so the suite can check who was written
// to as well as whether the request succeeded - the two are not the same, and
// the one that matters here is that a hidden design never leaves the building.
const SENT = [];
const mailerPath = require.resolve(path.join(ROOT, 'utils/mailer.js'));
require.cache[mailerPath] = {
  id: mailerPath, filename: mailerPath, loaded: true,
  exports: {
    sendMail: async (m) => { SENT.push(m); return { sent: true }; },
    verifyMail: async () => ({ ok: true }),
    isMailConfigured: () => true,
  },
};

let BASE = '';
const get = async (url, cookie) => {
  const headers = { 'X-Forwarded-Proto': 'https' };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(BASE + url, { headers, redirect: 'manual' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
};

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra === undefined ? '' : '  ->  ' + JSON.stringify(extra))); }
};

// Logging in, which the admin half needs and the public half must not.
let COOKIE = '';
async function login() {
  const db = require(path.join(ROOT, 'config/db.js'));
  const res = await fetch(BASE + '/login', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'https' },
    body: 'email=probe%40test.local&password=probe-pass-123',
  });
  COOKIE = (res.headers.get('set-cookie') || '').split(';')[0];
  // express-session flushes the response before the store write finishes.
  const sid = decodeURIComponent(COOKIE.replace(/^connect\.sid=/, '')).replace(/^s:/, '').split('.')[0];
  for (let i = 0; i < 100 && sid; i++) {
    const [[row]] = await db.query('SELECT data FROM sessions WHERE session_id = ?', [sid]);
    if (row && /"user"/.test(row.data || '')) break;
    await new Promise(d => setTimeout(d, 20));
  }
}

const asAdmin = async (method, url, body, isForm) => {
  const opts = { method, headers: { Cookie: COOKIE, 'X-Forwarded-Proto': 'https' }, redirect: 'manual' };
  if (body && isForm) opts.body = body;
  else if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(BASE + url, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
};

// A one-pixel PNG, so the suite carries its own picture rather than reaching
// for a file that may not be there.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');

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
  BASE = 'http://127.0.0.1:' + server.address().port;
  console.log('App on', BASE, '\n');

  console.log('The admin half is shut without a login');
  let r = await get('/api/catalogue');
  check('listing is refused', r.status === 401 || r.status === 403, r.status);
  r = await asAdmin('POST', '/api/catalogue');
  check('adding is refused', r.status === 401 || r.status === 403, r.status);

  await login();

  console.log('\nAdding a design');
  const form = new FormData();
  form.append('category', 'Motifs');
  form.append('name', 'Peacock border');
  form.append('code', 'MTF-021');
  form.append('image', new Blob([PNG], { type: 'image/png' }), 'peacock.png');
  r = await asAdmin('POST', '/api/catalogue', form, true);
  check('it goes in', r.json && r.json.success === true, r.json);
  const liveId = r.json.id;

  const hidden = new FormData();
  hidden.append('category', 'Patterns');
  hidden.append('name', 'Not for customers');
  hidden.append('code', 'SECRET-1');
  hidden.append('image', new Blob([PNG], { type: 'image/png' }), 'secret.png');
  r = await asAdmin('POST', '/api/catalogue', hidden, true);
  const hiddenId = r.json.id;
  await asAdmin('PUT', '/api/catalogue/' + hiddenId, { isActive: false });

  const bad = new FormData();
  bad.append('category', 'Motifs');
  bad.append('image', new Blob([Buffer.from('%PDF-1.4')], { type: 'application/pdf' }), 'x.pdf');
  r = await asAdmin('POST', '/api/catalogue', bad, true);
  check('a PDF is refused - this is a gallery', r.json.success === false, r.json);

  const noCat = new FormData();
  noCat.append('category', 'Nonsense');
  noCat.append('image', new Blob([PNG], { type: 'image/png' }), 'x.png');
  r = await asAdmin('POST', '/api/catalogue', noCat, true);
  check('an unknown category is refused', r.json.success === false, r.json);

  console.log('\nThe page, and the address it used to have');
  // THE CATALOGUE IS A ROOM IN THE CLIENT PORTAL NOW. The office gives out
  // one link: /catalogue sends whoever holds the old one to its door, and
  // what that page used to ask for is shut behind the same door.
  r = await get('/catalogue');
  check('the old address points into the portal', r.status === 302, r.status);
  r = await get('/catalogue/api/items');
  check('and its list is shut to a stranger', r.status === 404, r.status);

  // Inside, the room reads it at its own address.
  const { seat } = require(path.join(ROOT, 'scripts/lib/clientSeat.js'));
  const jar = await seat(db, (u, o) => fetch(BASE + u, o), 'arabella');
  const ROOM = '/client/arabella/catalogue';
  r = await get(ROOM + '/api/items', jar);
  check('the room lists the designs', r.json && r.json.success === true, r.status);
  check('lists the live design', r.json.data.length === 1, r.json);
  check('and names it', r.json.data[0].name === 'Peacock border', r.json.data);

  const body = JSON.stringify(r.json);
  check('the hidden one is not in the reply at all',
    !/SECRET-1/.test(body) && !/Not for customers/.test(body), body);

  console.log('\nThe pictures');
  r = await get('/catalogue/image/' + liveId);
  check('a live picture is served', r.status === 200, r.status);
  r = await get('/catalogue/image/' + hiddenId);
  check('a hidden one is not, even by its id', r.status === 404, r.status);
  r = await get('/catalogue/image/999999');
  check('and a missing one answers the same way, so ids cannot be fished for',
    r.status === 404, r.status);

  // ── THE OFFICE'S OWN SCREEN ──
  //
  // It used to point at /catalogue/thumb/:id, which belongs to the
  // customer's router, and that address was shut when the customer's links
  // became one link - so every thumbnail on the admin page became a broken
  // picture and nobody noticed. It has its own route now.
  console.log('\nThe office screen\'s pictures');
  const thumbRes = await fetch(BASE + '/api/catalogue/thumb/' + liveId,
    { headers: { Cookie: COOKIE, 'X-Forwarded-Proto': 'https' }, redirect: 'manual' });
  check('the office screen gets its thumbnail', thumbRes.status === 200, thumbRes.status);
  check('and it is served as a picture',
    /^image\//.test(String(thumbRes.headers.get('content-type') || '')),
    thumbRes.headers.get('content-type'));
  const noSession = await get('/api/catalogue/thumb/' + liveId);
  check('a stranger does not', noSession.status === 401 || noSession.status === 302,
    noSession.status);

  // The addresses the two screens actually use, read out of the files. This
  // is the exact thing that regressed: the pages were pointing at a path
  // that had been shut, and nothing checked.
  const officeView = require('fs').readFileSync(
    path.join(ROOT, 'views/views/catalogue.ejs'), 'utf8');
  check('the office screen asks its own route for pictures',
    /src="\/api\/catalogue\/thumb\//.test(officeView));
  check('and not the customer address that was shut',
    !/src="\/catalogue\/thumb\//.test(officeView));
  const customerView = require('fs').readFileSync(
    path.join(ROOT, 'views/catalogue.ejs'), 'utf8');
  check("the customer's page asks the room it was opened in",
    /BASE \+ '\/thumb\/'/.test(customerView));
  check('and not a path at the root',
    !/src="\/catalogue\/thumb\//.test(customerView));

  console.log('\nShowing it again');
  await asAdmin('PUT', '/api/catalogue/' + hiddenId, { isActive: true });
  r = await get(ROOM + '/api/items', jar);
  check('it comes back on the public page', r.json.data.length === 2, r.json.data.length);

  console.log('\nEmailing a selection');
  SENT.length = 0;
  r = await get(ROOM + '/api/items', jar);
  const liveIds = r.json.data.map(x => x.id);

  const mail = (body) => fetch(BASE + ROOM + '/api/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: jar },
    body: JSON.stringify(body),
  }).then(async x => ({ status: x.status, json: await x.json().catch(() => null) }));

  let m = await mail({ email: 'customer@example.com', ids: liveIds });
  check('a signed-in customer can email their picks',
    m.json && m.json.success === true, m.json);
  check('the mail went to them', SENT.some(s => s.to === 'customer@example.com'),
    SENT.map(s => s.to));
  check('and the office got a copy', SENT.length >= 2, SENT.map(s => s.to));

  // "Private Limited" is the registered name and belongs on an offer letter,
  // not in a subject line a bride reads. The two names are kept apart in
  // utils/office.js precisely so a change to one does not move the other.
  const toCustomer = SENT.find(x => x.to === 'customer@example.com') || {};
  check('the subject calls the office by its trading name',
    /Arabella Papers/.test(toCustomer.subject || '')
    && !/Private Limited/i.test(toCustomer.subject || ''), toCustomer.subject);
  check('and so does the letter itself',
    !/Private Limited/i.test(toCustomer.html || '')
    && !/Private Limited/i.test(toCustomer.text || ''),
    /Private Limited/i.test(toCustomer.html || '') ? 'in the html' : 'in the plain text');
  // The plain-text copy is built on a different line from the html one, and
  // read COMPANY after the html had been moved over.
  check('the plain-text copy names it too',
    /Arabella Papers/.test(toCustomer.text || ''), (toCustomer.text || '').slice(0, 60));

  // The one that matters: a design taken down must not be reachable by
  // quoting its number at the mailer either.
  //
  // Hidden again first. The step above deliberately put it back on the public
  // page, and an earlier version of this check ran against it while it was
  // live and passed for the wrong reason.
  await asAdmin('PUT', '/api/catalogue/' + hiddenId, { isActive: false });
  SENT.length = 0;
  m = await mail({ email: 'customer@example.com', ids: [hiddenId] });
  check('a hidden design cannot be mailed out by its id',
    m.json && m.json.success === false, m.json);
  check('and nothing was sent', SENT.length === 0, SENT.map(s => s.to));

  m = await mail({ email: 'not-an-email', ids: liveIds });
  check('a bad address is refused', m.json.success === false, m.json);
  m = await mail({ email: 'customer@example.com', ids: [] });
  check('an empty selection is refused', m.json.success === false, m.json);

  let blocked = 0;
  for (let i = 0; i < 8; i++) {
    const x = await mail({ email: 'spam@example.com', ids: liveIds });
    if (x.status === 429) blocked++;
  }
  check('sending over and over gets cut off', blocked > 0, { blocked });

  console.log('\nA customer sending us their own design');
  SENT.length = 0;
  const before = (await get(ROOM + '/api/items', jar)).json.data.length;
  const theirs = (fields, files) => {
    const fd = new FormData();
    Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
    (files || []).forEach(f => fd.append('files', new Blob([f.body], { type: f.type }), f.name));
    return fetch(BASE + ROOM + '/api/theirs', { method: 'POST', body: fd, headers: { cookie: jar } })
      .then(async x => ({ status: x.status, json: await x.json().catch(() => null) }));
  };

  let t = await theirs({ name: 'Riya', email: 'riya@example.com', note: 'My own monogram.' },
    [{ body: PNG, type: 'image/png', name: 'my-monogram.png' }]);
  check('it goes, with no login', t.json && t.json.success === true, t.json);
  check('their file is attached',
    SENT[0] && (SENT[0].attachments || []).length === 1, SENT[0] && SENT[0].attachments);
  check('and a reply reaches them',
    SENT[0] && SENT[0].replyTo === 'riya@example.com', SENT[0] && SENT[0].replyTo);

  // The thing that makes a public mail route safe: the sender does not get to
  // say who it reaches. Whatever is posted, it goes to the office.
  SENT.length = 0;
  t = await theirs({ email: 'riya@example.com', to: 'victim@example.com', office: 'victim@example.com' },
    [{ body: PNG, type: 'image/png', name: 'x.png' }]);
  check('a sender cannot choose the recipient',
    SENT.every(s => s.to !== 'victim@example.com'), SENT.map(s => s.to));

  t = await theirs({ email: 'riya@example.com' });
  check('nothing attached is refused', t.json.success === false, t.json);
  t = await theirs({ email: 'nope' }, [{ body: PNG, type: 'image/png', name: 'x.png' }]);
  check('a bad address is refused', t.json.success === false, t.json);
  t = await theirs({ email: 'riya@example.com' },
    [{ body: Buffer.from('MZ'), type: 'application/x-msdownload', name: 'x.exe' }]);
  check('an executable is refused', t.json.success === false, t.json);

  // Nothing a stranger posts should end up sitting on the public page.
  const after = (await get(ROOM + '/api/items', jar)).json.data.length;
  check('and none of it lands in the catalogue', after === before, { before, after });

  // A refusal is not a send. Somebody who mistypes their address a few times
  // must not find themselves locked out without a single mail having gone.
  for (let i = 0; i < 6; i++) await theirs({ email: 'nope' }, [{ body: PNG, type: 'image/png', name: 'x.png' }]);
  t = await theirs({ email: 'riya@example.com' }, [{ body: PNG, type: 'image/png', name: 'x.png' }]);
  check('being refused does not use up the allowance', t.json.success === true, t.json);

  let stopped = 0;
  for (let i = 0; i < 9; i++) {
    const x = await theirs({ email: 'riya@example.com' },
      [{ body: PNG, type: 'image/png', name: 'x.png' }]);
    if (x.status === 429) stopped++;
  }
  check('but sending over and over does get cut off', stopped > 0, { stopped });

  // ══════════════════════════════════════════════════════
  // THE FONT ROOM
  //
  // Fonts is browsed differently from the rest of the catalogue: four
  // shelves, one page shown large, and the PDF of each shelf to take away.
  // What is worth proving is the part that is easy to get silently wrong -
  // which pages belong to which shelf, and that a download button is only
  // offered when there is something behind it.
  // ══════════════════════════════════════════════════════
  console.log('\nThe font library');
  const fontPage = async (shelf, n) => {
    await db.query(
      `INSERT INTO catalogue_items
         (category, sub_category, name, code, file_name, mime_type, bytes, thumb, sort_order, is_active)
       VALUES ('Fonts', ?, ?, '', ?, 'image/jpeg', ?, ?, ?, 1)`,
      [shelf, shelf + ' / Page ' + n, shelf + '.pdf:' + n, PNG, PNG, n]);
  };
  for (let i = 1; i <= 3; i++) await fontPage('Serif', i);
  for (let i = 1; i <= 2; i++) await fontPage('Script', i);

  let f = await get(ROOM + '/api/fonts', jar);
  check('the shelves come back', f.json && f.json.success === true, f.json);
  const shelves = (f.json && f.json.shelves) || [];
  check('all four of them, in the order the office set',
    shelves.map(x => x.label).join('|') === 'Serif|Sans Serif|Script|Display & Decorative',
    shelves.map(x => x.label));
  // The bound volume is the button at the top, not a fifth chip. It was in
  // the same table, and without this it would have drawn one.
  check('the complete library is handed over separately',
    f.json.library && f.json.library.shelf === 'library'
    && !shelves.some(x => x.shelf === 'library'), f.json.library);
  const serifShelf = shelves.find(x => x.label === 'Serif');
  const scriptShelf = shelves.find(x => x.label === 'Script');
  const sansShelf = shelves.find(x => x.label === 'Sans Serif');
  check('each shelf counts its own pages',
    serifShelf.pages === 3 && scriptShelf.pages === 2 && sansShelf.pages === 0,
    shelves.map(x => x.label + ':' + x.pages));

  // What the chip says it holds is the office's own figure, because a page
  // carries several faces and nothing here can count them.
  await db.query("UPDATE font_library SET count_text = '125+ fonts' WHERE shelf = 'serif'");
  f = await get(ROOM + '/api/fonts', jar);
  check('and says what the office typed, where they typed it',
    f.json.shelves.find(x => x.label === 'Serif').count_text === '125+ fonts');

  // A shelf with nowhere to download from still has to be browsable: only
  // the button goes, not the chip.
  check('a shelf with no file still comes back',
    f.json.shelves.every(x => 'pdf_url' in x) && !f.json.shelves[0].pdf_url,
    f.json.shelves.map(x => x.pdf_url));
  const view = require('fs').readFileSync(path.join(ROOT, 'views/catalogue.ejs'), 'utf8');
  check('and the page leaves a button with nowhere to go out',
    /\.fr-all\[hidden\], \.fr-dl\[hidden\] \{ display: none; \}/.test(view));

  await db.query("UPDATE font_library SET pdf_url = 'https://example.test/serif.pdf' WHERE shelf = 'serif'");
  f = await get(ROOM + '/api/fonts', jar);
  check('once there is a file, the link is handed over',
    f.json.shelves.find(x => x.label === 'Serif').pdf_url === 'https://example.test/serif.pdf');

  // THE PAGES THEMSELVES still come down the ordinary items route, so the
  // room can tell which page belongs to which shelf.
  r = await get(ROOM + '/api/items', jar);
  const serifPages = r.json.data.filter(i => i.sub_category === 'Serif');
  check('a font page says which shelf it is on', serifPages.length === 3, serifPages.length);
  check('and a border still says nothing',
    r.json.data.filter(i => i.category === 'Motifs').every(i => !i.sub_category));

  // THE ONE THAT WOULD NOT BE NOTICED FOR A SEASON. "SANS SERIF FONTS.pdf"
  // ends in the word serif, so an importer that tests for serif first files
  // every sans-serif page under Serif - and the only sign is a count nobody
  // can check without opening the book.
  const importer = require('fs').readFileSync(path.join(ROOT, 'scripts/import-catalogue.py'), 'utf8');
  check('the importer asks about sans serif before serif',
    importer.indexOf("'sans serif'") > -1
    && importer.indexOf("'sans serif'") < importer.indexOf("('serif',"), 'FONT_SHELVES order');
  // And the bound library is never rendered into the gallery: its pages are
  // the same pages, so the room would show every one of them twice.
  check('and leaves the bound library out of the gallery',
    /SKIP_WHOLE_LIBRARY/.test(importer));

  // THE RAIL COUNTS FACES UNDER FONTS, NOT PAGES. "FONTS 154" beside four
  // shelves holding 497 faces is the very number the client objected to -
  // and it can only be right if the shelves are fetched when the page
  // loads, not when somebody happens to open Fonts.
  check('the rail is told how many faces the shelves hold',
    /function fr_total\(\)/.test(view) && /counts\.Fonts = faces/.test(view));
  check('and the shelves are asked for as the page loads',
    /if \(!FR_READY\) fr_boot\(\);/.test(view));

  // The shelves put up for this section come down again: what follows counts
  // what is on the public page, and five font pages would make it lie.
  await db.query("DELETE FROM catalogue_items WHERE category = 'Fonts'");

  console.log('\nDeleting');
  r = await asAdmin('DELETE', '/api/catalogue/' + hiddenId);
  check('it goes', r.json.success === true, r.json);
  r = await get(ROOM + '/api/items', jar);
  check('and the public page is down to one', r.json.data.length === 1, r.json.data.length);

  server.close();
  await db.end().catch(() => {});
  await admin.query('DROP DATABASE `' + TEST_DB + '`');
  await admin.end();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  console.log('Throwaway database dropped.');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
