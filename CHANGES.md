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
| Routes (JSON API) | `routes/api/*.js` (orders, pms, fms, fmsTasks, dashboards, pricing, inventory, stock, scot, prospects, bfProspects, ccProspects, recruitment, hr, leaves, joining, designerScoring, clientActivity, userActivity, corrections, envelopeLinears, access, account, users, logs, export, files, uploads, bulk, cron) | One file per domain; mounted together as the API surface |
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
| Scripts (one-off / migration) | `scripts/import-*.js`, `scripts/import-*.py`, `scripts/fix-*.js`, `scripts/renumber-*.js`, `scripts/tag-*.js`, `scripts/code-*.js`, `scripts/set-font-counts.py`, `scripts/shrink-pdf.py` | One-off data import/fix scripts — treat as reference, not routinely re-run |
| Scripts (smoke tests) | `scripts/smoke-*.js` | Manual smoke-test scripts per feature area (run individually via `npm run smoke:*` or `node scripts/...`) |
| Scripts (browse/debug) | `scripts/browse-*.js`, `scripts/probe-*.js` | Ad-hoc inspection scripts for diagnosing specific records/flows |

## Known Issues

| Issue | Area | Status | Notes |
|-------|------|--------|-------|
| | | | |

## Change Log

### YYYY-MM-DD — type: short title
- What: 
- Why: 
- Files: 
- DB/API impact: 
- Risks: 
- How to test: 
- Status: 
