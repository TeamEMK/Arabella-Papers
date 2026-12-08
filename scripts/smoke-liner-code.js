/**
 * WHAT A LINER IS CALLED.
 *
 *   node scripts/smoke-liner-code.js
 *
 * No database and no server: this is the rule itself. Before 8 December
 * every category span its own initials (CT-FB-01); the office asked for one
 * running number for the whole catalogue instead (APL-001, APL-002...), and
 * this is what the rule looks like now that it no longer knows which
 * category a design is in.
 */
const path = require('path');
const fs = require('fs');
const { codeFor, PREFIX } = require('../utils/linerCode');
const { ENVELOPE_LINEAR_SEED } = require('../config/initDb');

const ROOT = path.join(__dirname, '..');
const api = fs.readFileSync(path.join(ROOT, 'routes/api/envelopeLinears.js'), 'utf8');

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra === undefined ? '' : '  ->  ' + JSON.stringify(extra))); }
};
const NL = String.fromCharCode(10);

console.log(NL + 'The code itself');
check('the prefix is the one the office asked for', PREFIX === 'APL', PREFIX);
check('just the prefix and the number',
  codeFor(1) === 'APL-001', codeFor(1));
check('padded to three figures, so a list of them sorts the way somebody reads it',
  codeFor(6) === 'APL-006', codeFor(6));
check('and padding does not cut a bigger number short',
  codeFor(104) === 'APL-104', codeFor(104));
check('nor a number past a thousand',
  codeFor(1200) === 'APL-1200', codeFor(1200));
// Counting starts at one, so a zero or a missing number is the first design
// rather than a design called 000 that nobody can find.
check('a number below one is still the first',
  codeFor(0) === 'APL-001', codeFor(0));
check('and so is no number at all', codeFor() === 'APL-001', codeFor());

// THE WHOLE REASON FOR THE CHANGE. The old rule read the section and
// category in; this one does not take them at all, which is what makes one
// running number possible - there is nothing left for two categories to
// disagree about, because the code no longer says where a design lives.
check('the function does not ask which category a design is in',
  codeFor.length <= 1, codeFor.length);

console.log(NL + "The office's own catalogue");
const pairs = [];
for (const [section, cats] of ENVELOPE_LINEAR_SEED) {
  for (const category of cats) pairs.push([section, category]);
}
check('the seed still holds five sections', ENVELOPE_LINEAR_SEED.length === 5,
  ENVELOPE_LINEAR_SEED.length);
check('and twenty-one categories', pairs.length === 21, pairs.length);

console.log(NL + 'Looking a design up by its own name');
const { looksLikeCode, codeMatches, words: tagWords } = require('../utils/linerTags');

check('a code is recognised as one', looksLikeCode('APL-007'));
check('however it is spaced or cased', looksLikeCode('apl 007') && looksLikeCode('apl007'));
check('a description is not', !looksLikeCode('blue flower'));
// Bare digits are not a name either - there is a 07 in plenty of codes.
check('and neither is a number on its own', !looksLikeCode('07'));

check('the whole code finds the design', codeMatches('APL-007', 'APL-007'));
check('and so does the end of it', codeMatches('007', 'APL-007'));
check('punctuation and case are ignored',
  codeMatches('apl 007', 'APL-007') && codeMatches('apl007', 'APL-007'));
check('a different design is not found', !codeMatches('APL-007', 'APL-070'));

// THE TRAP THIS USED TO AVOID BY ACCIDENT, AND NO LONGER DOES.
//
// "CT-TS-07" broke into two-letter scraps, both too short for words() to
// keep, so a code that reached matches() by mistake found every design in
// the book: an empty "asked" list is read as no question at all. "APL-007"
// is three letters and a number - "apl" is long enough to count as a word
// now, so the same mistake would find NOTHING instead (no design is ever
// tagged "apl"), which is the safer failure but still not a reason to let
// a code reach the word search. What actually stops it is unchanged: both
// routes ask looksLikeCode() first and send a code to codeMatches(), never
// to matches() - checked below, rather than relying on how short a prefix
// happens to be.
check('a code is still not nothing (it would have failed open on the old prefix)',
  tagWords('APL-007').length > 0, tagWords('APL-007'));
const linears = fs.readFileSync(path.join(ROOT, 'routes/linears.js'), 'utf8');
for (const [label, src] of [['routes/linears.js', linears], ['routes/api/envelopeLinears.js', api]]) {
  const byName = src.indexOf('looksLikeCode(q)');
  const viaMatches = src.indexOf('matches(q,');
  check('and ' + label + ' sends a code to codeMatches before matches() ever runs',
    byName > -1 && viaMatches > -1 && byName < viaMatches,
    { byName, viaMatches });
}

console.log(NL + 'The parts that do the naming agree on where it lives');
const imp = fs.readFileSync(path.join(ROOT, 'scripts/import-envelope-linears.py'), 'utf8');
check('the API names a design from the one rule',
  /require\(['"]\.\.\/\.\.\/utils\/linerCode['"]\)/.test(api) && /codeFor\(/.test(api));
// The counter is for the whole catalogue now, not a column per category -
// kept in app_settings, which the restricted customer login is never
// granted, the same way every other internal counter is kept from it.
check('the next number comes from one counter, not a column per category',
  /liner_code_next/.test(api) && !/envelope_linears SET code_next/.test(api));
// The import is Python and the rule is JavaScript, so it must not keep its
// own copy - it hands the job to the same script a person would run.
check('and the import hands the job over rather than copying the rule',
  /code-envelope-linears\.js/.test(imp) && !/CT-|initials\(/.test(imp));

const codeScript = fs.readFileSync(path.join(ROOT, 'scripts/code-envelope-linears.js'), 'utf8');
// Once given, a code must go on meaning the same design.
check('the filler only ever fills a blank',
  /if \(String\(r\.code \|\| ''\)\.trim\(\)\) \{ already\+\+; continue; \}/.test(codeScript));
check('and it counts from the highest used, not from how many there are',
  /highest = Math\.max\(highest, Number\(m\[1\]\)\)/.test(codeScript));
check('counted across the whole catalogue, not one category at a time',
  /liner_code_next/.test(codeScript) && !/envelope_linears c/.test(codeScript));

console.log(NL + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
