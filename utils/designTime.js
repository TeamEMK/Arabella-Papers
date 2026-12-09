/**
 * THE DEADLINE A DESIGNER PROMISED, AS AN ACTUAL MOMENT.
 *
 * possible_design_time is free text on the row - the punch form offers a
 * fixed list (10 Minutes, 1 Hour, EOD...) but also takes a custom answer
 * ("Tomorrow 11 am"), and nothing stops an order punched before the field
 * existed from carrying nothing at all. Scoring a designer against a
 * deadline nobody can read back is worse than not scoring it, so a custom
 * or unrecognised answer returns null rather than a guess.
 */
const FIXED_MINUTES = {
  '10 minutes': 10,
  '30 minutes': 30,
  '1 hour': 60,
  '1.5 hours': 90,
  '2 hours': 120,
  '4 hours': 240,
};

/**
 * The moment this order was due, given when it was punched.
 *
 * EOD is read as the end of the punch day in the office's own timezone -
 * the one every other deadline in this app is counted in (see utils/urgency.js).
 * Returns null for anything else: a custom answer or a blank.
 */
function deadlineFor(punchedAt, promised) {
  if (!punchedAt) return null;
  const text = String(promised || '').trim().toLowerCase();
  if (!text) return null;

  const punch = punchedAt instanceof Date ? punchedAt : new Date(punchedAt);
  if (isNaN(punch)) return null;

  if (text === 'eod') {
    // 23:59:59 IST of the punch day, worked out from the IST calendar date
    // rather than from UTC midnight - the two disagree for 5.5 hours a day.
    const ist = new Date(punch.getTime() + 5.5 * 60 * 60 * 1000);
    const y = ist.getUTCFullYear(), m = ist.getUTCMonth(), d = ist.getUTCDate();
    return new Date(Date.UTC(y, m, d, 18, 29, 59)); // 23:59:59 IST == 18:29:59 UTC
  }

  const minutes = FIXED_MINUTES[text];
  if (!minutes) return null;
  return new Date(punch.getTime() + minutes * 60 * 1000);
}

module.exports = { deadlineFor, FIXED_MINUTES };
