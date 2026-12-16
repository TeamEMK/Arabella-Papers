/**
 * Every section of the app, in the order the side panel lists them.
 *
 * `rule` is what a role opens on its own — the same conditions that have been
 * in this file since the app went in, moved into one list so the side panel,
 * the view routes and the Access Control page all read from a single place
 * instead of three copies drifting apart.
 *
 * A rule is only the starting point. utils/access.js lays the per-person
 * grants from the Access Control page over the top; somebody with no grants
 * resolves to exactly their rule, which is what everyone gets today.
 *
 * `group` is the heading the side panel files it under. Fourteen tabs in one
 * flat column read as a wall; the headings are what turn it back into a list
 * of a few things. A heading with nothing under it is never drawn, so somebody
 * who opens four tabs sees no headings they cannot use.
 *
 * `icon` is a Font Awesome 6 class. The side panel shows icons alone when it is
 * collapsed, so every item needs one — keep it here with the item rather than
 * in the template, so adding a tab is a one-line change.
 *
 * `locked` sections are not on offer from the Access Control page. Their APIs
 * sit behind requireRole('SuperAdmin'), so handing the tab to anybody else
 * would open a page whose every button answers 403.
 */
const SECTIONS = [
  {
    id: 'dashboard', group: 'Orders', name: 'Orders Dashboard', icon: 'fa-clipboard-list',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head' || role.includes('Designer'),
  },
  {
    id: 'tillApproval', group: 'Orders', name: 'Till Approval', icon: 'fa-circle-check',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head' || role.includes('TillApprover'),
  },
  // Changes the client asks for by email after the design is done. Open to
  // everyone: a designer's own corrections are the point of the page, and
  // raising one is guarded in the API rather than by hiding the tab.
  { id: 'corrections', group: 'Orders', name: 'Corrections', icon: 'fa-pen-ruler', rule: () => true },

  // ── ASMP ──
  // The calling list and the sheet-driven work, together. Both are about
  // chasing a thing along rather than building it, which is why neither sat
  // comfortably under Orders or in a group of its own.
  //
  // SUPERADMIN ONLY, EXCEPT FMS TASK. The group was assembled out of tabs
  // that each kept the rule it already had, which left it ragged: SCOT was
  // open to every designer and the rest were not. The office asked for the
  // group to be SuperAdmin's, and kept FMS Task open - that one is where a
  // person finds the work handed to them, not a list of other people's
  // businesses. A tab added here later should take the SuperAdmin rule
  // unless it is somebody's own work in the same way.
  //
  // Access Control can still grant any of these to a named person on top; the
  // rule is the floor, not the ceiling. A heading is only drawn for a group
  // somebody has a tab in, so this is invisible to everybody else.

  // SCOT folds out of the Orders Dashboard as well, and both draw the same
  // partial - but somebody whose job is ringing clients should not have to
  // open a board of orders to get at it.
  //
  // It used to be open to every designer. Six people lose the tab by this,
  // and Access Control can hand it back to any of them by name.
  {
    id: 'scot', group: 'ASMP', name: 'SCOT', icon: 'fa-phone-volume',
    rule: (role) => role === 'SuperAdmin',
  },
  // Work that lives in a Google Sheet — an enquiry or an order walked through
  // its steps. Two tabs, because they are two jobs: mapping a sheet is done
  // once by whoever sets the process up, and working a step is done every day
  // by everybody else. One page carrying both put a setup button in front of
  // people who will never press it.
  {
    id: 'fmsAdmin', group: 'ASMP', name: 'FMS Admin', icon: 'fa-sitemap',
    rule: (role) => role === 'SuperAdmin',
  },
  // THE ONE EXCEPTION IN THIS GROUP, and deliberately so. Everything else
  // here is a list of other people's businesses or somebody's setup screen.
  // This is where a person goes to see the work that has been handed to
  // them, and locking it would mean the people doing the steps could not see
  // their own. Being named on a step is what puts anything on this page, so
  // somebody on no step sees an empty tab rather than a locked door.
  { id: 'fms', group: 'ASMP', name: 'FMS Task', icon: 'fa-diagram-project', rule: () => true },
  // The dealers and stationers being worked on - 928 of them, out of the
  // spreadsheet several people had been adding to for years. It sits with
  // SCOT because it is the other half of the same job: SCOT says who to ring
  // back, this says who to ring in the first place.
  //
  // Contact details for 928 businesses, so it is not on offer to the floor.
  {
    id: 'prospects', group: 'ASMP', name: 'Prospects', icon: 'fa-address-book',
    rule: (role) => role === 'SuperAdmin',
  },
  // The shops that already sell a competitor's wedding stationery - 7,041 of
  // them, read off a public find-a-retailer page. Beside Prospects because it
  // is the same job one step earlier: these are names nobody has touched yet.
  //
  // Contact details for seven thousand businesses, so not on offer to the floor.
  // BELLA PAPERS IS A ROOM, NOT A LIST.
  //
  // It opens on its own small index - one line today, "CC Prospects", with
  // the Carlson Craft retailers behind it - because the office means to put
  // more of Bella's work in here later.
  //
  // The id is what the address is built from (/app/bella-papers) and what
  // every saved section grant is keyed on, so renaming it from ccProspects
  // took two other things with it: config/initDb.js moves the existing
  // grants across on the next boot, and routes/index.js sends the old
  // address to the new one. Neither is optional - without the first, every
  // SuperAdmin keeps their grant and nobody else does; without the second,
  // a bookmark lands on the dashboard with no idea why.
  {
    id: 'bellaPapers', group: 'ASMP', name: 'Bella Papers', icon: 'fa-store',
    rule: (role) => role === 'SuperAdmin',
  },
  // Bella Figura's dealer list - 395 of them, read off their public find-us
  // map. The third of these lists and the smallest, beside the other two
  // because it is the same job on a different competitor.
  //
  // Contact details for other people's businesses, so SuperAdmin like the
  // rest of this group.
  {
    id: 'bfProspects', group: 'ASMP', name: 'BF Prospects', icon: 'fa-shop',
    rule: (role) => role === 'SuperAdmin',
  },
  {
    // 'Production & Dispatch' is named in full rather than caught by an
    // includes() on 'Production': a role matched by a fragment is a trap for
    // whoever adds the next role with that word in it.
    id: 'productionBD', group: 'Production', name: 'Production Dashboard', icon: 'fa-industry',
    rule: (role) => role === 'SuperAdmin' || role.includes('Production Manager')
      || role === 'Production & Dispatch',
  },
  // Same board, the orders from before the August cutoff. Whoever works the
  // queue is who needs to look one of them up, so it goes right below it.
  {
    id: 'oldProduction', group: 'Production', name: 'Backup Production', icon: 'fa-box-archive',
    rule: (role) => role === 'SuperAdmin' || role.includes('Production Manager'),
  },
  // The PMS: where every order is in the flow, and who it is waiting on.
  // Open to everyone, like the Corrections tab, because being named on a step
  // is what puts anything on these pages - somebody on no step sees an empty
  // board rather than a locked door, and the floor is most of who needs them.
  { id: 'pms', group: 'PMS', name: 'PMS Dashboard', icon: 'fa-gauge-high', rule: () => true },
  { id: 'pmsTasks', group: 'PMS', name: 'My Tasks', icon: 'fa-list-check', rule: () => true },
  { id: 'pmsOrders', group: 'PMS', name: 'Orders (Steps)', icon: 'fa-box', rule: () => true },
  // How the flow works, drawn from the live catalogue rather than written
  // out, so editing a step updates the documentation with it.
  { id: 'pmsFlow', group: 'PMS', name: 'Workflow', icon: 'fa-diagram-project', rule: () => true },
  // Where the TAT of each step is set. Nearly every one starts empty: what a
  // production stage really takes cannot be read out of the old data, since
  // one form stamps them all at once. Until they are filled the board runs
  // but marks nothing late.
  {
    id: 'pmsAdmin', group: 'PMS', name: 'Step Settings', icon: 'fa-sliders',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head'
      || role.includes('Production Manager'),
  },
  {
    id: 'dispatchBD', group: 'Dispatch', name: 'Dispatch Dashboard', icon: 'fa-truck-fast',
    rule: (role) => role === 'SuperAdmin' || role === 'Accounts'
      || role === 'Production & Dispatch',
  },
  // The same board, for parcels sent before the cutoff. Whoever works the
  // queue is who needs to look one up, so it sits right below it.
  {
    // The two archive boards stay with the roles that owned them. This one is
    // for somebody working today's floor and today's parcels; the cutoff
    // archives are a different job and were not asked for.
    id: 'oldDispatch', group: 'Dispatch', name: 'Backup Dispatch', icon: 'fa-box-archive',
    rule: (role) => role === 'SuperAdmin' || role === 'Accounts',
  },
  // What paper is in stock is asked by everyone who takes an order, so the
  // tab is open to all.
  { id: 'stock', group: 'Company', name: 'Stock', icon: 'fa-layer-group', rule: () => true },
  // Company equipment — laptops, phones, SIMs, and who is holding them. Open
  // to everyone, because what a person holds is theirs to look at and to hand
  // back. Handing kit out and taking it in is the custodian's job, and that is
  // guarded in the API rather than by hiding the tab.
  { id: 'inventory', group: 'Company', name: 'Inventory', icon: 'fa-laptop', rule: () => true },
  // Everybody takes leave, so everybody gets the tab. What differs is what is
  // on it: your own requests, plus everyone's if you are the one deciding.
  { id: 'leave', group: 'Company', name: 'Leave', icon: 'fa-calendar-check', rule: () => true },
  // Delegation + Checklist (modules/tasks). Everybody is given work, so
  // everybody gets the tab; what they may do on it is decided by the task API.
  { id: 'tasks', group: 'Company', name: 'Tasks', icon: 'fa-list-check', rule: () => true },
  // Staff records carry mobiles, emergency contacts and document status, so
  // the tab is not offered to anyone who has no business opening it.
  {
    id: 'hr', group: 'Company', name: 'HR', icon: 'fa-id-card',
    rule: (role) => role === 'SuperAdmin' || role.includes('HR'),
  },
  // The step before HR: people being interviewed, and what a selected one
  // sends back before their first day.
  //
  // Tighter than HR, on purpose: this one holds Aadhaar and PAN scans, so it
  // opens for nobody but a SuperAdmin by role. It is deliberately not `locked`
  // — somebody who really does handle hiring can still be handed it, one
  // person at a time, from the Access Control page, which leaves a decision
  // behind it instead of a whole role quietly having it.
  {
    id: 'recruitment', group: 'Company', name: 'Recruitment', icon: 'fa-user-plus',
    rule: (role) => role === 'SuperAdmin',
  },
  // What a job should be quoted at, from the client's own calculator.
  //
  // SuperAdmin alone. The page shows the whole price list and the standing
  // 50% discount - what the office pays for its own work and what it takes
  // off every quote - which is the tightest thing in here after the Aadhaar
  // scans on the Recruitment tab.
  //
  // Deliberately not `locked`: somebody who really does quote work can still
  // be handed it one person at a time from the Access Control page, which
  // leaves a decision behind it instead of a whole role quietly having it.
  {
    id: 'pricing', group: 'Admin', name: 'Pricing Calculator', icon: 'fa-calculator',
    rule: (role) => role === 'SuperAdmin',
  },
  {
    id: 'o2dsummary', group: 'Admin', name: 'Analytics', icon: 'fa-chart-line',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head',
  },
  // One place to pull any board's orders by designer, date and stage, and take
  // them away in Excel. It reads every board, so it is an admin's tab.
  {
    id: 'report', group: 'Admin', name: 'Report', icon: 'fa-file-lines',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head',
  },
  {
    // Open to everybody, and narrowed for most of them: the API gives an
    // admin the whole log and gives everybody else only their own entries.
    // Somebody wanting to check what they themselves changed on an order had
    // nowhere to look before, and asking an admin for it is a poor use of two
    // people's time.
    id: 'logs', group: 'Admin', name: 'Logs', icon: 'fa-clock-rotate-left',
    rule: () => true,
  },
  {
    // Logs answers "what happened to this order". This answers "what did this
    // person do", which needed both logs at once and the users table to know
    // they describe the same people under different names.
    id: 'userActivity', group: 'Admin', name: 'User Activity', icon: 'fa-user-clock',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head',
  },
  {
    // The same question as User Activity, asked about the customer portal
    // instead of the office: who registered, when, and which door they
    // actually opened - see client_activity in config/schema.sql.
    id: 'clientActivity', group: 'Admin', name: 'Client Activity', icon: 'fa-user-check',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head',
  },
  {
    // What a designer's own numbers look like, pulled out of the orders
    // they have already touched - turnaround, revisions, and how often the
    // client's answer is a clean approval rather than a modification.
    id: 'designerScoring', group: 'Admin', name: 'Designer Scoring', icon: 'fa-ranking-star',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head',
  },
  {
    // What goes up here is what the client's customers see on /catalogue,
    // which needs no login - so it is kept to the people who already decide
    // what the office shows the outside world.
    id: 'catalogue', group: 'Admin', name: 'Design Catalogue', icon: 'fa-images',
    rule: (role, domain) => role === 'SuperAdmin' || domain === 'Head',
  },
  {
    // Reference material a designer looks things up in, so everybody, like
    // Stock and Inventory. Not Admin: the Design Catalogue sits there because
    // what goes into it appears on the public /catalogue page, and this has
    // no public side at all.
    id: 'envelopeLinears', group: 'Company', name: 'Envelope Linears',
    icon: 'fa-envelope-open-text', rule: () => true,
  },
  // Dealers and stationers sent a physical sample kit, kept apart from
  // Prospects because this is a record of a kit already sent rather than
  // somebody still to be called. SuperAdmin alone, like Pricing and
  // Recruitment above — deliberately not `locked`, so it can still be
  // handed to a named person from the Access Control page.
  {
    id: 'sampleKit', group: 'Admin', name: 'Sample Kit', icon: 'fa-box-open',
    rule: (role) => role === 'SuperAdmin',
  },
  // A record of dealer meetings — same shape as Sample Kit above, plus which
  // US state it was in. SuperAdmin alone, same reasoning as Sample Kit.
  {
    id: 'meeting', group: 'Admin', name: 'Meeting', icon: 'fa-handshake',
    rule: (role) => role === 'SuperAdmin',
  },
  {
    id: 'users', group: 'Admin', name: 'Users', icon: 'fa-users',
    rule: (role) => role === 'SuperAdmin', locked: true,
  },
  {
    id: 'access', group: 'Admin', name: 'Access Control', icon: 'fa-user-shield',
    rule: (role) => role === 'SuperAdmin', locked: true,
  },
];

// Bulk Upload has no tab of its own: it is reached from the Bulk Upload
// button inside the Add Dealer, Add Designer and New Order modals, where
// someone with a list to import actually is. The view itself is still
// permission-checked in routes/views.js.

const SECTION_IDS = SECTIONS.map(s => s.id);
const MANAGEABLE_SECTIONS = SECTIONS.filter(s => !s.locked);
const MANAGEABLE_IDS = MANAGEABLE_SECTIONS.map(s => s.id);

/**
 * The sections a role opens by itself, before any per-person grant. Pure — no
 * database — so the Access Control page can show what somebody would have on
 * their role alone next to what they actually have.
 */
function defaultSectionIds(role, domain) {
  const roleStr = role ? role.toString().trim() : '';
  const dom = domain || '';
  return SECTIONS.filter(s => s.rule(roleStr, dom)).map(s => s.id);
}

module.exports = { SECTIONS, SECTION_IDS, MANAGEABLE_SECTIONS, MANAGEABLE_IDS, defaultSectionIds };
