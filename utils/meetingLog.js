const db = require('../config/db');

// Only these are ever edited from the form — entry_date is stamped by the
// server once and never shown as editable, so it has no place in a diff.
const FIELDS = {
  dealer_name: 'Dealer Name',
  company_name: 'Company Name',
  state: 'State',
  meeting_date: 'Meeting Date',
  duration_minutes: 'Duration (Minutes)',
  remark: 'Remark',
};

function text(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
}

function actor(user) {
  if (!user) return 'Unknown';
  if (typeof user === 'string') return user;
  return user.username || user.email || 'Unknown';
}

async function insert(rows) {
  if (!rows.length) return;
  const values = rows.map(r => [r[0], r[1], r[2], r[3].slice(0, 500), r[4].slice(0, 500), r[5]]);
  await db.query(
    `INSERT INTO meeting_logs (meeting_id, action, field, old_value, new_value, changed_by) VALUES ?`,
    [values],
  );
}

// Call BEFORE the UPDATE runs — it reads the current row to work out the
// "from" side. Only fields that genuinely change are written, so saving a
// form untouched leaves no trace.
async function logMeetingUpdate(meetingId, updates, user) {
  try {
    const cols = Object.keys(updates || {}).filter(c => FIELDS[c]);
    if (!cols.length) return;

    const [rows] = await db.query(
      `SELECT ${cols.map(c => '`' + c + '`').join(', ')} FROM meetings WHERE id = ? LIMIT 1`,
      [meetingId],
    );
    const before = rows[0] || {};
    const who = actor(user);

    const changed = cols
      .map(col => [col, text(before[col]), text(updates[col])])
      .filter(([, from, to]) => from !== to)
      .map(([col, from, to]) => [meetingId, 'Updated', FIELDS[col], from, to, who]);

    await insert(changed);
  } catch (err) {
    console.error(`[meeting-log] ${meetingId}: could not record the update:`, err.message);
  }
}

async function logMeetingEvent(meetingId, action, detail, user) {
  try {
    await insert([[meetingId, action, detail || '', '', '', actor(user)]]);
  } catch (err) {
    console.error(`[meeting-log] ${meetingId}: could not record "${action}":`, err.message);
  }
}

module.exports = { logMeetingUpdate, logMeetingEvent, FIELDS };
