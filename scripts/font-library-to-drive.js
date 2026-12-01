/**
 * PUT THE FONT CATALOGUES ON DRIVE AND REMEMBER WHERE THEY WENT.
 *
 *   node scripts/font-library-to-drive.js "<folder of PDFs>"
 *   node scripts/font-library-to-drive.js "<folder>" --live    # writes the live rows
 *   node scripts/font-library-to-drive.js "<folder>" --dry     # uploads nothing
 *
 * WHY THESE FILES CANNOT COME OUT OF THIS APP.
 * The four shelves run from 8MB to 88MB and the bound library is 152MB.
 * Vercel refuses to pass a reply over 4.5MB, so "Download full catalog"
 * cannot be a route here however it is written - it has to be a link to
 * somewhere that serves big files, and the only such place this app already
 * holds a key to is Drive.
 *
 * WHY THESE ONES ARE SHARED PUBLICLY, WHEN ROUTES/API/FILES.JS EXISTS TO
 * STOP EXACTLY THAT. That route is about work: artwork, proofs, a customer's
 * own files, things a stranger holding a link should not get. These are the
 * catalogue - the book the office prints to hand out, and already mails to
 * anybody who asks. Making the type specimens public is not a leak, it is
 * the point of them. Nothing else in the folder is touched.
 *
 * Running it again REPLACES the file of the same name, so the link that is
 * already on the page keeps working after a re-cut catalogue is uploaded.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { getDriveClient, designFolder, vectorFolder } = require('../utils/drive');

// The folder the five live in, inside the folder this app already owns.
const FOLDER_NAME = 'Arabella Font Library';

// Which row in font_library each file belongs to. Sans is tested before
// serif because "SANS SERIF FONTS.pdf" ends in the word serif as well, and
// the wrong order would hang the sans-serif download off the serif chip.
const SHELVES = [
  ['library', /library/i],
  ['sans-serif', /sans[\s_-]*serif/i],
  ['serif', /serif/i],
  ['script', /script/i],
  ['display', /display|decorative/i],
];

const shelfOf = (name) => (SHELVES.find(([, re]) => re.test(name)) || [])[0] || '';

async function folderId(drive) {
  // Whichever of the app's own folders this machine knows about. A developer
  // usually has only VECTOR_DRIVE_FOLDER_ID set, and the service account can
  // write there - it is where the print-ready artwork already goes. The
  // catalogues get a folder of their own inside it either way, so they do
  // not sit among the artwork.
  const parent = designFolder() || vectorFolder();
  if (!parent) throw new Error('Neither DRIVE_FOLDER_ID nor VECTOR_DRIVE_FOLDER_ID is set.');
  const found = await drive.files.list({
    q: `name = '${FOLDER_NAME}' and '${parent}' in parents`
       + " and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
    fields: 'files(id, name)',
    supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  if (found.data.files.length) return found.data.files[0].id;
  const made = await drive.files.create({
    requestBody: {
      name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder', parents: [parent],
    },
    fields: 'id', supportsAllDrives: true,
  });
  return made.data.id;
}

async function putFile(drive, folder, file) {
  const name = path.basename(file);
  // Replaced, not duplicated: the link on the page is the file's id, so a
  // re-cut catalogue has to land on top of the old one or every customer's
  // bookmark goes to last season's book.
  const existing = await drive.files.list({
    q: `name = '${name.replace(/'/g, "\\'")}' and '${folder}' in parents and trashed = false`,
    fields: 'files(id)', supportsAllDrives: true, includeItemsFromAllDrives: true,
  });

  const media = { mimeType: 'application/pdf', body: fs.createReadStream(file) };
  let id;
  if (existing.data.files.length) {
    id = existing.data.files[0].id;
    await drive.files.update({ fileId: id, media, supportsAllDrives: true });
  } else {
    const made = await drive.files.create({
      requestBody: { name, parents: [folder] },
      media, fields: 'id', supportsAllDrives: true,
    });
    id = made.data.id;
  }

  // Anyone with the link may read it. See the note at the top: this is the
  // catalogue, which exists to be handed out.
  try {
    await drive.permissions.create({
      fileId: id, requestBody: { role: 'reader', type: 'anyone' }, supportsAllDrives: true,
    });
  } catch (e) {
    if (!/already|duplicate/i.test(e.message || '')) throw e;
  }
  return id;
}

/**
 * The address that actually downloads.
 *
 * drive.google.com/uc?export=download stops at a "this file is too big to
 * scan for viruses" page for anything over about 100MB, and the bound
 * library is 152MB - so the one button the client asked for by name would
 * have led to a warning screen. This is the address that page posts to.
 */
const downloadUrl = (id) =>
  'https://drive.usercontent.google.com/download?id=' + id + '&export=download&confirm=t';

async function connect(live) {
  if (live) {
    const line = fs.readFileSync(path.join(__dirname, '..', '.env.backup'), 'utf8')
      .split(/\r?\n/).find(l => l.startsWith('LIVE_DB_URL='));
    if (!line) throw new Error('LIVE_DB_URL is not in .env.backup');
    return mysql.createConnection(line.split('=').slice(1).join('=').trim());
  }
  return mysql.createConnection({
    host: process.env.DB_HOST, port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
}

(async () => {
  const folderArg = process.argv[2];
  const live = process.argv.includes('--live');
  const dry = process.argv.includes('--dry');
  if (!folderArg) throw new Error('Say which folder the PDFs are in.');

  const pdfs = fs.readdirSync(folderArg)
    .filter(f => f.toLowerCase().endsWith('.pdf'))
    .map(f => path.join(folderArg, f));
  if (!pdfs.length) throw new Error('No PDFs in ' + folderArg);

  console.log('Target: ' + (dry ? 'DRY RUN - nothing is uploaded' : (live ? 'LIVE database' : 'local database')));
  const drive = getDriveClient();
  const folder = dry ? '(not made)' : await folderId(drive);
  const db = dry ? null : await connect(live);

  for (const file of pdfs) {
    const name = path.basename(file);
    const shelf = shelfOf(name);
    const mb = (fs.statSync(file).size / 1048576).toFixed(1);
    if (!shelf) {
      console.log(`  ${name.slice(0, 44).padEnd(44)} ${mb.padStart(6)} MB  skipped - not one of the five`);
      continue;
    }
    // GOOGLE WILL NOT SCAN ANYTHING OVER ABOUT 100MB, and what it shows a
    // browser instead is "Google Drive can't scan this file for viruses.
    // Download anyway?" - a page the customer has to get past, on the one
    // button the client asked for by name. curl is handed the bytes either
    // way, so no quick check catches this; the size does.
    // scripts/shrink-pdf.py re-cuts a catalogue at a lower resolution, which
    // took the bound library from 152MB to 50MB with nothing visible lost.
    //
    // Said before the upload, and on a dry run too - which is when somebody
    // would still have time to do something about it.
    if (fs.statSync(file).size > 100 * 1048576) {
      console.log(`  ${name.slice(0, 44).padEnd(44)} ${mb.padStart(6)} MB  OVER 100MB - a browser`
        + ` will be shown Google's "can't scan this file" page first.`);
      console.log('      Re-cut it:  python scripts/shrink-pdf.py "' + file + '" "<out.pdf>"');
    }
    if (dry) {
      console.log(`  ${name.slice(0, 44).padEnd(44)} ${mb.padStart(6)} MB  would go to ${shelf}`);
      continue;
    }
    const id = await putFile(drive, folder, file);
    const url = downloadUrl(id);
    const [res] = await db.query(
      'UPDATE font_library SET pdf_url = ?, updated_by = ? WHERE shelf = ?',
      [url, 'font-library-to-drive', shelf]);
    console.log(`  ${name.slice(0, 44).padEnd(44)} ${mb.padStart(6)} MB  -> ${shelf}`
      + (res.affectedRows ? '' : '  (no such row in font_library)'));
    console.log(`      ${url}`);
  }

  if (db) await db.end();
  console.log('\nDone. The page reads these links through /catalogue/api/fonts.');
})().catch(e => { console.error(e.message); process.exit(1); });
