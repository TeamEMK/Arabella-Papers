/**
 * THE ONE-TIME RENUMBER - APL-001 through the whole catalogue.
 *
 *   node scripts/renumber-liner-codes.js                 # say what it would do
 *   node scripts/renumber-liner-codes.js --write          # do it, on this machine's DB_NAME
 *   node scripts/renumber-liner-codes.js --write --live   # do it, on live
 *
 * Every category used to spell out its own initials - CT-FB-01 for the first
 * in Floral & Botanical. The office asked for that gone on 8 December: one
 * running number for the whole catalogue, in the order the categories are
 * already shown (section_order, sort_order, then each category's own
 * sort_order), continuing through every one rather than restarting at each
 * category.
 *
 * THIS IS THE ONE EXCEPTION TO "A CODE NEVER MOVES ONCE IT IS GIVEN" (see
 * utils/linerCode.js). Every design gets a new name here, on purpose, at the
 * office's own instruction, knowing it: a code already read out to a dealer
 * stops meaning that design the moment this runs. That is not a side effect
 * of this script - it is the thing it was asked to do.
 *
 * BEFORE WRITING ANYTHING, the full old_code -> new_code mapping is saved to
 * a file next to this one so there is a record of what every design used to
 * be called, in case anybody needs to trace an old code back.
 *
 * Idempotent in the sense that matters: run with --write a second time and
 * every design keeps the number it was just given, because the second run
 * sees codes already in the new APL-### shape and leaves them alone - only a
 * code NOT in that shape is renumbered. A normal catalogue has none left
 * after the first run.
 */
require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const mysql = require('mysql2/promise');
const { codeFor, PREFIX } = require('../utils/linerCode');
const { connectLive } = require('../utils/liveDb');

const WRITE = process.argv.includes('--write');
const LIVE = process.argv.includes('--live');
const dbArg = process.argv.indexOf('--db');
const DB = dbArg > -1 ? process.argv[dbArg + 1] : process.env.DB_NAME;
const NL = String.fromCharCode(10);
const ALREADY_NEW = new RegExp('^' + PREFIX + '-\\d+$');

(async () => {
  const conn = LIVE ? await connectLive(mysql) : await mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: DB,
  });

  console.log('Database: ' + (LIVE ? 'LIVE' : DB));

  const [cats] = await conn.query(
    `SELECT id, section, category FROM envelope_linears
      WHERE is_active = 1
      ORDER BY section_order, sort_order, id`);

  let n = 0;
  const plan = [];      // [id, oldCode, newCode]
  const unchanged = []; // already APL-###, left alone

  for (const cat of cats) {
    const [rows] = await conn.query(
      `SELECT id, code FROM envelope_linear_items
        WHERE category_id = ? AND is_active = 1
        ORDER BY sort_order, id`, [cat.id]);
    for (const r of rows) {
      if (ALREADY_NEW.test(String(r.code || ''))) {
        unchanged.push(r.id);
        continue;
      }
      n++;
      plan.push([r.id, r.code, codeFor(n)]);
    }
    if (rows.length) {
      console.log('  ' + String(cat.category).padEnd(36) + rows.length + ' designs');
    }
  }

  console.log(NL + plan.length + ' to renumber, ' + unchanged.length + ' already in the new shape.');
  console.log('Would run from ' + (plan[0] && plan[0][2]) + ' to ' + (plan[plan.length - 1] && plan[plan.length - 1][2]));

  if (!plan.length) {
    console.log('Nothing to do.');
    await conn.end();
    return;
  }

  // The record, written before anything else happens - whatever this run
  // does or does not go on to do. Outside the repo, on the Desktop, where
  // somebody can actually find it later rather than it sitting untracked at
  // the root of a git checkout.
  const auditPath = path.join(
    os.homedir(), 'Desktop',
    'renumber-liner-codes-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(auditPath, JSON.stringify({
    database: LIVE ? 'LIVE' : DB,
    at: new Date().toISOString(),
    mapping: plan.map(([id, oldCode, newCode]) => ({ id, oldCode, newCode })),
  }, null, 2));
  console.log('Old -> new codes written to ' + auditPath);

  if (!WRITE) {
    console.log(NL + 'Nothing was written. Run it again with --write' + (LIVE ? ' --live' : '') + '.');
    await conn.end();
    return;
  }

  for (const [id, , newCode] of plan) {
    await conn.query('UPDATE envelope_linear_items SET code = ? WHERE id = ?', [newCode, id]);
  }

  // The counter picks up from here, so the very next design uploaded
  // through the screen continues the same sequence rather than colliding
  // with what was just written.
  await conn.query(
    `INSERT INTO app_settings (name, value, updated_by)
     VALUES ('liner_code_next', ?, 'renumber-liner-codes.js')
     ON DUPLICATE KEY UPDATE
       value = GREATEST(CAST(value AS UNSIGNED), VALUES(value)),
       updated_by = VALUES(updated_by)`,
    [String(n)]);

  // Said back from the table, not from the plan - the point is that the
  // rows really are all different now, not that the list we meant to write
  // was.
  const [[count]] = await conn.query(
    `SELECT COUNT(*) AS n, COUNT(DISTINCT code) AS d
       FROM envelope_linear_items WHERE is_active = 1 AND code <> ''`);
  console.log(NL + 'Written. ' + count.n + ' named designs, ' + count.d + ' different names.');
  if (count.n !== count.d) {
    console.error('TWO DESIGNS SHARE A NAME. Look before trusting any of them.');
    process.exit(1);
  }
  await conn.end();
})().catch(e => { console.error(e); process.exit(1); });
