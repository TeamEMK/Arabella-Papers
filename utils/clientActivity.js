// ══════════════════════════════════════════════════════
// WHAT A CLIENT DID, WRITTEN DOWN
//
// The office asked for more than "who registered" - which door they opened,
// which envelope liner or catalogue design they actually looked at. See
// client_activity in config/schema.sql for the table and why it is not
// every request.
//
// ONE FUNCTION, CALLED FROM EVERY DOOR, so there is one rule for what gets
// written rather than four routes each deciding for themselves - which is
// how one of them ends up logging thumbnails and the admin screen ends up
// unreadable.
//
// FAILS SILENTLY, ALWAYS. A customer opening a liner must never see an
// error because the log of them doing it could not be written - the
// feature is the page, not the record of the page.
// ══════════════════════════════════════════════════════
const db = require('../config/clientDb');

/**
 * Record one thing a signed-in client did.
 *
 * Takes the request rather than the pieces separately, because every caller
 * already has one, and reads req.session.client - the seat seat() in
 * routes/clientPortal.js puts there - rather than res.locals.portalWho:
 * the moment of signing in IS the request that creates the session, so
 * res.locals (filled by the requireClient middleware on the NEXT request)
 * is not there yet to read.
 *
 * Does nothing at all outside the portal. The same route files are mounted
 * at the fully public addresses too (/liners, /catalogue, with no login),
 * and a request with nobody signed in is not a client's activity to record.
 */
async function logClientActivity(req, action, detail) {
  const who = req.session && req.session.client;
  if (!who || !who.email || !who.brand) return;
  try {
    await db.query(
      `INSERT INTO client_activity (client_user_id, brand, email, action, detail)
       VALUES (?, ?, ?, ?, ?)`,
      [
        who.id || null,
        who.brand,
        String(who.email).slice(0, 255),
        String(action || '').slice(0, 40),
        String(detail || '').slice(0, 255),
      ],
    );
  } catch (err) {
    // Logged once, to the server's own console, for whoever is watching it -
    // never to the customer, and never by throwing back into the route that
    // called this.
    console.error('[client-activity] could not write ' + action + ': ' + err.message);
  }
}

module.exports = { logClientActivity };
