# Changes

Read the rules below before using this file. Then use the Project Map to find relevant files before scanning the codebase.

## Rules

- Entries in the Change Log go newest first.
- Each Change Log entry includes: date, type (feature/fix/refactor/chore), what changed, why, files touched, DB/API impact, risks, how to test, and status (done/in progress/blocked).
- Update the Project Map whenever a file's purpose changes or a new area is added.
- Update Known Issues whenever a bug is found or resolved.
- Never write secrets, keys, passwords or customer data here.

## Project Map

| Area | Files | Notes |
|------|-------|-------|
| App entry | `server.js`, `api/index.js` | Express app bootstrap; `api/index.js` is the Vercel serverless entry wrapping `server.js` |
| Routes (pages) | `routes/index.js`, `routes/views.js`, `routes/auth.js`, `routes/catalogue.js`, `routes/clientPortal.js`, `routes/linears.js`, `routes/quote.js`, `routes/track.js` | Server-rendered EJS page routes |
| Routes (JSON API) | `routes/api/*.js` (orders, pms, fms, fmsTasks, dashboards, pricing, inventory, stock, scot, prospects, bfProspects, ccProspects, recruitment, hr, leaves, joining, designerScoring, clientActivity, userActivity, corrections, envelopeLinears, access, account, users, logs, export, files, uploads, bulk, cron, sampleKits, meetings) | One file per domain; mounted together as the API surface |
| Sample Kit | `routes/api/sampleKits.js`, `utils/sampleKitLog.js`, `views/views/sampleKit.ejs` | SuperAdmin-only tab tracking kits sent to dealers, with a full edit history per entry |
| Meeting | `routes/api/meetings.js`, `utils/meetingLog.js`, `utils/usStates.js`, `views/views/meeting.ejs` | SuperAdmin-only tab tracking dealer meetings, same shape as Sample Kit plus a US-state dropdown (default New York) and a full edit history per entry |
| FMS (File Management System) | `utils/fms/*.js`, `routes/api/fms.js`, `routes/api/fmsTasks.js` | Core order/file tracking domain — columns, detection, introspection, repo logic |
| PMS (Production Mgmt System) | `utils/pms/*.js`, `routes/api/pms.js` | Production clock/engine logic |
| Tasks module | `modules/tasks/*.js` (`core.js`, `arabella.js`, `index.js`, `routes/`, `schema.sql`) | Self-contained tasks subsystem with its own schema and routes |
| Views / templates | `views/*.ejs`, `views/views/*.ejs`, `views/partials/` | EJS templates for all server-rendered pages; `views/views/` holds the dashboard-style app pages (fms, pms, orders, inventory, hr, recruitment, etc.) |
| Client-facing pages | `public/join.html`, `public/portal/`, `routes/clientPortal.js`, `views/views/access.ejs` | Client portal / recruitment join flow |
| Pricing | `public/pricing/`, `public/pricing-arabella/`, `public/pricing-kpc/`, `utils/pricing.js`, `routes/api/pricing.js`, `views/views/pricing.ejs` | Brand-specific pricing pages and logic |
| Static front-end | `public/js/*.js` (`tasks-module.js`, `directUpload.js`, `install-app.js`, `version-watch.js`), `public/css/`, `public/sw.js`, `public/manifest.webmanifest` | Client-side JS, PWA service worker, styling |
| Auth / session / security | `middleware/auth.js`, `middleware/freshUser.js`, `middleware/tabClose.js`, `middleware/apiErrors.js`, `utils/loginGuard.js`, `utils/access.js`, `utils/clientAuth.js`, `utils/orderAccess.js` | Session auth, access control, login throttling |
| Database / config | `config/db.js`, `config/clientDb.js`, `config/initDb.js`, `config/schema.sql`, `config/client-portal-grants.sql` | MySQL connection + schema setup; `clientDb` is a separate client-portal DB connection |
| Google integration | `utils/drive.js`, `utils/googleCreds.js`, `utils/sheets.js`, `utils/sheet.js`, `utils/sheetCells.js`, `utils/newSheet.js` | Google Drive/Sheets sync (fonts, linears, reports) |
| Email / notifications | `utils/mailer.js`, `utils/notify.js`, `utils/offerLetter.js`, `utils/recruitEmail.js` | Transactional email and notification sending |
| Order/quote domain logic | `utils/orderId.js`, `utils/idgen.js`, `utils/linerCode.js`, `utils/linerTags.js`, `utils/quotePdf.js`, `utils/remake.js`, `utils/urgency.js`, `utils/vectorDuty.js`, `utils/vectorGate.js`, `utils/vectorReport.js` | Order ID generation, liner codes, quote PDFs, vector/urgency gating rules |
| Reporting | `utils/stageReport.js`, `utils/productionStages.js`, `utils/productionBoard.js`, `utils/clientActivity.js`, `utils/auditlog.js` | Stage/production reporting and audit logging |
| Scripts (ops) | `scripts/backup-*.{ps1,cmd,js}` | Live DB backup — see [[backup-script-shows-dialogs]], never run as a test |
| Scripts (one-off / migration) | `scripts/import-*.js`, `scripts/import-*.py`, `scripts/crop-enhance-catalogue.py`, `scripts/fix-*.js`, `scripts/renumber-*.js`, `scripts/tag-*.js`, `scripts/code-*.js`, `scripts/set-font-counts.py`, `scripts/shrink-pdf.py` | One-off data import/fix scripts — treat as reference, not routinely re-run |
| Scripts (smoke tests) | `scripts/smoke-*.js` | Manual smoke-test scripts per feature area (run individually via `npm run smoke:*` or `node scripts/...`) |
| Scripts (browse/debug) | `scripts/browse-*.js`, `scripts/probe-*.js` | Ad-hoc inspection scripts for diagnosing specific records/flows |

## Known Issues

| Issue | Area | Status | Notes |
|-------|------|--------|-------|
| | | | |

## Change Log

### 2026-12-18 — feature: "Track an Order" door on the client dashboard
- What: added a fifth door to the client dashboard (`views/client.ejs`), linking to `/track` - the
  app's own existing public order-tracking page (`routes/track.js`), which needs no login and is the
  link a dealer hands to their own customer. Opens in a new tab, unlike the other doors, since it needs
  no sign-in and leaving it open does not cost the dealer their dashboard session.
- Why: user asked for `mis.arabellapapers.com/track` to be added to the client dashboard - that domain
  is this app's own production address (see `utils/notify.js` and others), so this is a link to a page
  already built, not a new feature to write.
- Files: `views/client.ejs`.
- DB/API impact: none - a template-only change, no schema or route touched.
- Risks: none - additive link to an existing, already-public page.
- How to test: log into the client portal and confirm a "Track an Order" door appears alongside Envelope
  Liners / Design Catalogue / Paper Stock / Price Calculator, and that it opens `/track` in a new tab.
- Status: done, verified locally (server was already running from the previous session; EJS templates
  are not cached, so the edit took effect without a restart). Not pushed, not deployed live.

### 2026-12-17 — deploy: Wax Seal, Ribbon and Rhinestone pushed to the live database
- What: ran `scripts/import-catalogue.py "<folder>" --live` (Wax Seal: 2 pages, Ribbon: 5 pages,
  Rhinestone: 1 page) then `scripts/crop-enhance-catalogue.py "Wax Seal" "Ribbon" "Rhinestone" --live`
  against the live database, matching what had already been checked on the local dev DB. The first
  `--live` attempt failed on a memory error (see the fix entry below); confirmed nothing had been
  written before retrying with the fix in place.
- Why: explicit go-ahead from the user to push the catalogue content live, after everything had been
  verified locally.
- Files: none - data only; the code behind it (`routes/api/catalogue.js`, `views/catalogue.ejs`,
  `scripts/import-catalogue.py`, `scripts/crop-enhance-catalogue.py`) was already pushed to `origin/main`
  earlier today.
- DB/API impact: live `catalogue_items` now holds the same 8 rows as the local dev DB for these three
  categories (Ribbon 5, Wax Seal 2, Rhinestone 1), cropped and enhanced the same way.
- Risks: none remaining - verified row counts and total byte sizes directly against the live database
  after the run.
- How to test: open the live Design Catalogue (admin or client-facing) and confirm Wax Seal, Ribbon and
  Rhinestone show the same cropped, enhanced pages as local dev.
- Status: done. Live.

### 2026-12-17 — fix: oversized-page malloc failure in import-catalogue.py
- What: `render_fitting()` always rendered at the full requested DPI first and only shrank afterward if
  the JPEG was too big for a MEDIUMBLOB. For Wax Seal Chart's 39.5in x 52.4in second page, that first
  attempt needs the entire ~560MB raw bitmap in memory before it is ever compressed, and that single
  allocation failed outright (`malloc (559023750 bytes) failed`) when pushing to the live database, even
  though the machine had gigabytes free - twice in a row. Added a pre-check that picks a safe starting
  DPI from the page's own dimensions (capped at 40 megapixels raw) before the first render, so the live
  run never attempts that allocation at all; the existing shrink-further loop still runs if even that
  does not fit a MEDIUMBLOB.
- Why: discovered live - the live import of Wax Seal/Ribbon/Rhinestone failed twice with this error
  before the fix went in.
- Files: `scripts/import-catalogue.py`.
- DB/API impact: none directly - a script-only fix. Confirmed nothing had been committed to the live
  database by either failed attempt (`SELECT ... WHERE category IN (...)` returned no rows) before
  retrying.
- Risks: low. The cap only lowers the STARTING guess for very large pages; every normal catalogue page
  (letter-sized and smaller) is far under 40 megapixels at 300dpi and renders exactly as before.
- How to test: `python scripts/import-catalogue.py "<folder with a poster-sized PDF>" --dry` should
  report a safe starting DPI for the oversized page instead of crashing.
- Status: done and already relied on - see the deploy entry above, which succeeded only after this fix
  went in.

### 2026-12-17 — content: reverted Rhinestone back to one page, per the office's WhatsApp reply
- What: undid the two entries below. The office's own WhatsApp thread (Arabella Papers eMarketing BA
  group) was asked whether individual per-stone images were wanted and replied no - they want the
  catalogue "in the same category-wise format... with all related items grouped together in one image,"
  the same as every other category. Re-ran `scripts/import-catalogue.py` on the original `rhinestone
  PDF.pdf` to get a fresh single-page row, then `scripts/crop-enhance-catalogue.py "Rhinestone"` on it -
  same treatment Wax Seal and Ribbon already have. Deleted the 30 leftover individual-swatch rows (a
  different `file_name` pattern than the page import, so they survived the re-import and had to be
  removed by hand).
- Why: direct instruction from the office, overriding the earlier request to split it into 30 images.
- Files: none - data-only.
- DB/API impact: `catalogue_items` - back to exactly 1 Rhinestone row, same shape as before the split.
- Risks: none - reverts cleanly to a state already shipped and checked (see the fix entry further down).
- How to test: Design Catalogue, Rhinestone - one page, the whole chart, matching Wax Seal/Ribbon's look.
- Status: done on the local dev database only - not pushed, not run against the live database.

### 2026-12-17 — content: zoomed each Rhinestone swatch in on its own stone
- What: each of the 30 Rhinestone images (see entry below) still carried the original chart's large
  mostly-empty bordered square around a tiny stone, which read as "too much white" in the catalogue
  grid. Cropped each one down to the stone itself (code/label underneath left as is) and scaled it back
  up to fill the frame, so the stone is now the main thing on the tile instead of a speck in a blank box.
- Why: user said the tiles showed too much white space around each stone.
- Files: none - data-only change, ad-hoc script against the local dev DB bytes/thumb only (same
  reasoning as the entry below: a one-time re-shape of Rhinestone's own rows).
- DB/API impact: `catalogue_items.bytes`/`thumb` updated in place for all 30 Rhinestone rows (matched by
  `code`) - no rows added or removed.
- Risks: low, local DB only. The crop is found automatically per image (the square's border lines, then
  the largest blob of non-background pixels inside them), not by hand, so it was checked against several
  awkward cases before running on all 30: a near-invisible "clear" stone, black "onyx", a teardrop shape,
  and one stone sitting close enough to the top border that an early version of the detector missed the
  border line entirely and zoomed into blank wall instead of the stone - fixed by lowering how dark a
  border line has to read to count, and by taking the largest connected blob rather than the bounding box
  of every dark pixel (a couple of stray pixels near the border were otherwise stretching the crop back
  out to nearly the full square).
- How to test: open Design Catalogue, Rhinestone - every tile should show its stone filling most of the
  tile rather than a small dot in a mostly blank square.
- Status: done on the local dev database only - not pushed, not run against the live database.

### 2026-12-17 — content: Rhinestone split into 30 individual swatches
- What: replaced the single full-page Rhinestone catalogue item with 30 individual swatch images, one
  per rhinestone (e.g. "small rose pink" / AP-266), from the pre-cropped PNGs the user supplied in
  `Rhinestones_Original_PDF_Crops.zip`. Each file's own name ("01 AP-266 small rose pink.png") gave the
  sort order, code and display name directly - no manual data entry.
- Why: the single chart image made it hard to pick one stone; the user cropped it into 30 individual
  images and asked for those to be used instead.
- Files: none - data-only change, done with an ad-hoc script against the local dev DB (not saved as a
  project script, since it is a one-time re-shape of Rhinestone's own rows and nothing else in the
  catalogue works this way).
- DB/API impact: `catalogue_items` - deleted the 1 existing Rhinestone row, inserted 30 new ones
  (category 'Rhinestone', name and code from the filename, `bytes`/`thumb` both set to the PNG as
  supplied - the crops are small, ~140x125px, so no separate thumbnail was generated).
- Risks: low, local DB only. The supplied crops are low-resolution (sized for a grid tile, not for
  zooming into); worth a second look if the catalogue's zoom view is ever used on these.
- How to test: open Design Catalogue (admin or the client-facing one) and confirm Rhinestone shows 30
  tiles, each labelled with its own code and colour name.
- Status: done on the local dev database only - not pushed, not run against the live database.

### 2026-12-17 — fix: cropped and sharpened the Wax Seal, Ribbon and Rhinestone photos
- What: all 8 imported pages (Wax Seal: 2, Ribbon: 5, Rhinestone: 1) were photographed, not scanned, and
  carried the desk/binder background and a shadowed gap around the actual page, with a flat, slightly
  soft look. Added `scripts/crop-enhance-catalogue.py`, which finds the real page edges and crops to
  them, then lifts contrast and sharpens a little. Ran it once against all three categories in the
  local DB.
- Why: user asked for the images to be enhanced and cropped to the page content, not left as full
  photographed pages.
- Files: new `scripts/crop-enhance-catalogue.py`.
- DB/API impact: replaced the `bytes`/`thumb` of the same 8 `catalogue_items` rows added in the entry
  below — no schema change, no new rows.
- Risks: medium, caught before it shipped. A first version of the edge-finder used a single per-row/
  per-column brightness check, which worked for Wax Seal and Rhinestone but mistook the Ribbon PDF's one
  row of three near-black ribbons for "outside the page" and cropped off the title and two rows above
  it. Fixed by requiring a longer in-band run (2.5% of the image's own width/height) scanning in from
  each edge, so a single dark design band can never be mistaken for the image's own background however
  dark it runs — the search never even looks at what is deep inside the image. Re-imported fresh,
  unprocessed pages from the source PDFs before reprocessing, rather than cropping the already-cropped
  images, which would have stacked the crop and the sharpening a second time.
- How to test: open the Design Catalogue admin tab for Wax Seal, Ribbon and Rhinestone and confirm every
  page shows its full content (titles and every swatch row) with no mounting background or shadow strip
  at the edges. `python scripts/crop-enhance-catalogue.py "<category>" --dry` previews the crop box and
  file size without writing anything.
- Status: done on the local dev database only — not pushed, not run against the live database.

### 2026-12-17 — feature: imported the Wax Seal, Ribbon and Rhinestone designs
- What: ran `scripts/import-catalogue.py` against the three PDFs the user provided (`Wax Seal
  Chart.pdf`, `Ribbon PDF.pdf`, `rhinestone PDF.pdf`) to actually populate the three categories added
  earlier today — 8 pages in total (Wax Seal: 2, Ribbon: 5, Rhinestone: 1), rendered to JPEG the same
  way as every other volume in the catalogue.
- Why: user handed over the source PDFs for the three new categories right after they were added, so
  the categories would show real designs instead of being empty.
- Files: `scripts/import-catalogue.py` — taught `classify()` the "wax seal" / "ribbon" / "rhinestone"
  filename keywords, and added `render_fitting()` so one oversized page cannot fail the whole import:
  the second page of `Wax Seal Chart.pdf` is a 39.5in x 52.4in chart that renders to an 18MB JPEG at
  the usual 300dpi, over MySQL's 16MB `MEDIUMBLOB` ceiling — that one page alone now renders at a lower
  DPI (274dpi, picked automatically) instead of the whole run dying on it.
- DB/API impact: 8 new rows in `catalogue_items` (local dev DB only — see below).
- Risks: low. The DPI step-down only engages for a page that would not fit the column at all, so every
  normal page still renders at full 300dpi quality.
- How to test: confirmed directly in the local dev DB — `SELECT category, name, LENGTH(bytes) FROM
  catalogue_items WHERE category IN ('Wax Seal','Ribbon','Rhinestone')` returns all 8 rows with sane
  byte sizes. Open the Design Catalogue admin tab and the three categories should now show real pages
  instead of being empty.
- Status: done on the local dev database only. **Not run against the live database** — the import
  script treats that as a separate, explicit step (`--live`), and nothing in this conversation asked
  for it in so many words. Pushing the code changes and whether to run the import live is still
  pending the user's go-ahead.

### 2026-12-17 — feature: Wax Seal, Ribbon and Rhinestone categories on the Design Catalogue
- What: added three new categories — Wax Seal, Ribbon, Rhinestone — to the Design Catalogue, so the
  admin can upload designs under them and they show on the public /catalogue page with their own
  hand-drawn sidebar icon, the same way Borders/Fonts/Monograms/Motifs/Patterns/Order Form do.
- Why: user asked for these 3 to be added as new categories, from a screenshot of the public catalogue
  page's sidebar.
- Files: `routes/api/catalogue.js` (added the three names to the `CATEGORIES` list used for the admin
  upload dropdown and server-side validation), `views/catalogue.ejs` (added a `CAT_MARK` line-drawn icon
  for each, matching the existing house style, with a generic star icon as the fallback for anything
  not in the map).
- DB/API impact: none to the schema — `category` on `catalogue_items` is already a free-text column.
  The public catalogue's sidebar is built from whatever categories actually have an active item in
  them, so these three will not appear there until the admin uploads at least one design under each via
  the Design Catalogue tab.
- Risks: low — additive to a fixed list and an icon map; nothing existing changed.
- How to test: open the Design Catalogue admin tab, confirm Wax Seal/Ribbon/Rhinestone are in the
  category dropdown, upload a design under one, then open /catalogue as a client and confirm the new
  category appears in the sidebar with its own icon (not the generic star).
- Status: done (not yet pushed) — verified via the admin API: the three names appear in
  `GET /api/catalogue`'s `categories`, and uploading with an unrecognized category is still rejected.

### 2026-12-16 — feature: Duration (minutes) field on Meeting tab
- What: added a "Duration (Minutes)" field to the Meeting tab — a required number, not a Yes/No flag,
  per the user's choice. The list shows a "25+" badge next to any meeting that ran 25 minutes or more,
  computed in the view rather than stored, so it always matches the number on the row.
- Why: user asked to also record whether a meeting ran 25+ minutes; asked whether that should be a
  checkbox or an exact duration, and chose exact duration in minutes.
- Files: `config/schema.sql` (`meetings.duration_minutes` added to the `CREATE TABLE` for fresh
  installs), `config/initDb.js` (`COLUMN_MIGRATIONS` entry so the column reaches the database that was
  already deployed from today's earlier push), `utils/meetingLog.js` (field added to the history map),
  `routes/api/meetings.js` (validates it as a non-negative integer, required on create), `views/views/meeting.ejs` (input field, table column, 25+ badge).
- DB/API impact: one new column, `meetings.duration_minutes INT NOT NULL DEFAULT 0`, added via the
  existing column-migration mechanism — applies itself on next boot, no manual ALTER needed. Existing
  row(s) default to 0.
- Risks: low — additive column with a default, nothing existing reads or writes this column yet.
- How to test: open Meeting, add or edit an entry with a duration of 25 or more and confirm the "25+"
  badge appears; edit the duration again and check its history shows the old and new minute values.
- Status: done (not yet pushed) — verified locally: restarted the local server, confirmed the log line
  `Migrated: meetings.duration_minutes`, and the existing test row's duration updated and logged
  correctly.

### 2026-12-16 — fix: table headers unreadable on Sample Kit and Meeting tabs
- What: added the `table-dark` class to the `<thead>` of both tabs' main table and their history-modal
  table. Every other page in the app (`hr.ejs`, `inventory.ejs`, `logs.ejs`, etc.) uses it; it was missed
  when these two were written, so the header picked up a dark background from the global CSS with no
  matching light text — labels rendered black-on-black.
- Why: user reported the column labels on Sample Kit were unreadable (screenshot showed black text on a
  dark header).
- Files: `views/views/sampleKit.ejs`, `views/views/meeting.ejs`.
- DB/API impact: none.
- Risks: none — markup-only change.
- How to test: open Sample Kit or Meeting as SuperAdmin; the table header should show white text on a
  dark bar, matching every other tab in the app. Same for the history modal's table.
- Status: done (not yet pushed)

### 2026-12-16 — feature: Meeting tab (SuperAdmin only)
- What: new tab "Meeting" tracking dealer meetings — same fields as the Sample Kit tab (dealer name,
  company name, a date, an automatic entry date, a remark) plus a State dropdown of all 50 US states,
  defaulting to New York. Entries can be edited; every edit is written to a full history.
- Why: office asked for a Meeting tab with the same fields as Sample Kit, plus which state the meeting
  was in, defaulting to New York.
- Files: `config/schema.sql` (`meetings`, `meeting_logs` tables), `utils/usStates.js` (the 50-state
  list, New York default, shared by the API and the view), `utils/meetingLog.js` (history writer,
  modeled on `utils/sampleKitLog.js`), `routes/api/meetings.js` (list/add/edit/history, all
  `requireRole('SuperAdmin')`), `views/views/meeting.ejs` (table + add/edit modal with state dropdown +
  history modal), `utils/nav.js` (new `meeting` section, SuperAdmin rule, not `locked`), `server.js`
  (mounts `/api/meetings`).
- DB/API impact: two new tables (`meetings`, `meeting_logs`), created automatically on next boot via
  `config/schema.sql`'s `CREATE TABLE IF NOT EXISTS` — no manual migration needed. New endpoints under
  `/api/meetings`.
- Risks: low — new tables and routes, nothing existing touched. `entry_date` is set server-side
  (`CURDATE()`) and never accepted from the client. `state` is validated server-side against the fixed
  50-state list, so a tampered request cannot write an arbitrary string.
- How to test: log in as SuperAdmin, open the new "Meeting" tab under Admin, add a meeting (state
  defaults to New York), edit it, and open its history to confirm the edit is logged with who/from/to.
  Log in as a non-SuperAdmin and confirm the tab is absent and `/api/meetings` returns 403.
- Status: done (not yet pushed)

### 2026-12-16 — feature: Sample Kit tab (SuperAdmin only)
- What: new tab "Sample Kit" tracking kits sent to dealers — dealer name, company name, date sent, an
  automatic entry date, and a remark. Entries can be edited; every edit is written to a full history
  (who changed what, from what, to what).
- Why: office wants a record of sample kits sent out, visible only to SuperAdmin, with accountability
  on edits.
- Files: `config/schema.sql` (`sample_kits`, `sample_kit_logs` tables), `utils/sampleKitLog.js` (history
  writer, modeled on `utils/auditlog.js`), `routes/api/sampleKits.js` (list/add/edit/history, all
  `requireRole('SuperAdmin')`), `views/views/sampleKit.ejs` (table + add/edit modal + history modal),
  `utils/nav.js` (new `sampleKit` section, SuperAdmin rule, not `locked` so it can still be granted to
  a named person from Access Control), `server.js` (mounts `/api/sample-kits`).
- DB/API impact: two new tables (`sample_kits`, `sample_kit_logs`), created automatically on next boot
  via `config/schema.sql`'s `CREATE TABLE IF NOT EXISTS` — no manual migration needed. New endpoints
  under `/api/sample-kits`.
- Risks: low — new tables and routes, nothing existing touched. `entry_date` is set server-side
  (`CURDATE()`) and never accepted from the client, so it cannot be backdated by mistake.
- How to test: log in as SuperAdmin, open the new "Sample Kit" tab under Admin, add a kit, edit it, and
  open its history to confirm the edit is logged with who/from/to. Log in as a non-SuperAdmin and
  confirm the tab is absent and `/api/sample-kits` returns 403.
- Status: done (not yet pushed)
