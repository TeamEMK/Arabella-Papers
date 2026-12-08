// ══════════════════════════════════════════════════════
// WHAT A LINER IS CALLED
//
// Every design needs a name somebody can quote down a telephone. Until
// 8 December every category spelled out its own initials - CT-FB-01 for the
// first in Floral & Botanical - and the office asked for that gone: one
// prefix, one number, straight through the whole catalogue, APL-001 to
// APL-495 and on. PREFIX is the one line to change if that ever needs to
// read differently.
//
// A CODE NEVER MOVES ONCE IT IS GIVEN. Delete the fifth of four hundred and
// the rest keep their numbers; the next one added takes the number after the
// highest ever handed out, not the gap. A code that has been read out to a
// customer must still mean the same design next month, and renumbering is
// how it stops meaning anything at all. (The whole catalogue WAS renumbered
// once, on 8 December, at the office's own instruction, knowing every old
// CT-xx code it was replacing would stop answering to anything.)
// ══════════════════════════════════════════════════════

const PREFIX = 'APL';

/**
 * The code for the nth design in the catalogue, counting from one.
 */
function codeFor(n) {
  const num = Math.max(1, Number(n) || 1);
  return PREFIX + '-' + String(num).padStart(3, '0');
}

// Node only. This one is never served to a browser - the code is put on the
// row when the design is stored, and the page just shows what came back - so
// it takes no window export. The three files that ARE served had to be shut
// inside functions after two of them collided on a top-level name and killed
// each other; there is no reason to invite that here.
module.exports = { codeFor, PREFIX };
