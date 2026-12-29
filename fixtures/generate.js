#!/usr/bin/env node
'use strict';
/*
 * Builds every Gansett Tech Inventory fixture from the two hand-kept lists,
 * f1-students.csv and f1-staff.csv, plus the cases below. Synthetic only.
 * Deterministic: the same inputs give the same bytes. No dependencies.
 *
 *   node fixtures/generate.js
 *   node fixtures/generate.js --district real-data/district.json --out real-data/fixtures
 *
 * District values (email and AD domains, Wi-Fi names, OU names) come from
 * fixtures/district.sample.json, or from the file --district names; --out
 * writes elsewhere than fixtures/ (real-data/ is gitignored).
 *
 * Writes the outside world as the fakes (T11) serve it, record by record:
 * GAdmin org units, users and ChromeOS devices (Directory API shapes), the usage
 * truth behind GAdmin recent users and active time, PDQ devices (legacy v1 REST
 * shape), Meraki client searches, IIQ user records, the day-one assignments,
 * and CASES.md.
 * Paging, envelopes and errors are the fakes' job, not the fixtures'.
 */
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const argOf = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? path.resolve(process.argv[i + 1]) : dflt; };
const DIST = JSON.parse(fs.readFileSync(argOf('district', path.join(DIR, 'district.sample.json')), 'utf8'));
const OUT = argOf('out', DIR);
fs.mkdirSync(OUT, { recursive: true });
const TODAY = '2026-12-09';                 // the fixtures' "now"
const FIRST_DAY = '2026-10-26';             // 45 days of usage truth
const HOLIDAYS = new Set(['2026-11-11', '2026-11-26', '2026-11-27']);
const DOMAIN = DIST.emailDomain;
// An example AD domain for PDQ hostnames; the tool never reads it, so the real one stays out of git.
const HOST_DOMAIN = DIST.hostDomain;
const NB = DIST.adNetbios + '\\';             // DOMAIN\\user, as PDQ reports a last user
const DISTRICT_WAN = '198.51.100.10';       // TEST-NET-2 stands in for the district's public IP
const HOME_WAN = '203.0.113.57';            // TEST-NET-3: a student's home
const CLASS_YEAR_OF_K = 2039;               // 2026-27: class year = 2039 - grade, K = grade 0

// ---------- deterministic helpers ----------
function fnv(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function rng(seed) { let a = fnv(seed); return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const hexOf = (seed, n) => { let s = ''; for (let i = 0; s.length < n; i++) s += fnv(seed + '#' + i).toString(16).padStart(8, '0'); return s.slice(0, n); };
const digitsOf = (seed, n) => { let s = ''; for (let i = 0; s.length < n; i++) s += String(fnv(seed + '#' + i)).padStart(10, '0'); return s.slice(0, n); };
const pad2 = n => String(n).padStart(2, '0');
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const YESTERDAY = addDays(TODAY, -1);
const WINDOW_START = addDays(TODAY, -30);   // GAdmin active time covers the last 30 days
const DAYS = []; for (let d = FIRST_DAY; d <= YESTERDAY; d = addDays(d, 1)) DAYS.push(d);
const weekday = d => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w >= 1 && w <= 5; };
const schoolDay = d => weekday(d) && !HOLIDAYS.has(d);
const letters = s => s.normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase();
const ALNUM = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const csvCell = v => (v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
function readCsv(file) {
  const [head, ...lines] = fs.readFileSync(path.join(DIR, file), 'utf8').trim().split(/\r?\n/);
  const keys = head.split(',');
  return lines.map(l => Object.fromEntries(l.split(',').map((v, i) => [keys[i], v])));
}
const jsonLines = arr => '[\n' + arr.map(x => JSON.stringify(x)).join(',\n') + '\n]\n';
const jsonMap = obj => '{\n' + Object.entries(obj).map(([k, v]) => JSON.stringify(k) + ': ' + JSON.stringify(v)).join(',\n') + '\n}\n';
const write = (file, text) => fs.writeFileSync(path.join(OUT, file), text);

// ---------- cases ----------
const CASE_TEXT = {
  'clean-swap': 'Clean swap: two NPS 7th graders, each the apparent user of the other\'s Chromebook since Nov 2.',
  'triangle-swap': 'Triangle swap: three NPS 6th graders, each using the next one\'s Chromebook since Nov 9.',
  'multi-swap': 'Multi swap: four NPS 8th graders in a 4-cycle since Nov 4.',
  'spare-in-use': 'A spare (NPS Spares) used daily since Nov 16 by a student whose own Chromebook has been idle since Nov 13.',
  'idle': 'An assigned Chromebook with no active day in the 30-day window (last used Oct 29).',
  'stray-days': 'Student absent Nov 30 to Dec 4; the Chromebook shows short active time on Dec 1 and Dec 3 with nobody signing in.',
  'library-loan': 'Library loaners: one borrowed and returned (Nov 30 to Dec 4), one out now (since Dec 7), others with short loans or idle.',
  'repair-loan': 'Repair loaner R5 used since Nov 20 by a student whose own Chromebook went idle on Nov 19.',
  'leaver': 'NPS 8th grader whose Google account is suspended; the Chromebook is still assigned and idle since Nov 17.',
  'returner': 'Student who left in October and is back: account active, no assigned device, using library loaner L12 since Dec 1; their old Chromebook sits in Spares.',
  'ou-drift': 'A 5th grader\'s Chromebook (class of 2034) sitting in NPS/Students/2033.',
  'retained-same-email': 'Retained student: grade 6, OU NPS/Students/2033, but the email still ends in 32.',
  'email-changed': 'Retained student whose email was reissued (…33); the old …32 address is an alias. The day-one assignment still names the old email; the student number bridges them.',
  'email-collision': 'Two students derive the same email (Michael and Mick Schumacher, both class of 2034); the second got the first two letters of his first name.',
  'one-off-sign-in': 'A classmate signed in once yesterday, so GAdmin recent users lists them first, but the apparent user is still the assigned student (not a swap).',
  'outside-annotated-user': 'GAdmin annotated user changed directly in GAdmin to another student\'s name, not through the tool.',
  'enroller-as-annotated-user': 'GAdmin annotated user holds the enrolling tech\'s email (counts as unset). True of most Chromebooks; the record listed is one example.',
  'feb-prototype-annotated-user': 'GAdmin annotated user in the Feb 2026 prototype\'s `First Lastname (grade)` form, so the grade is a year old. About half of NPS assigned Chromebooks; the record listed is one example.',
  'off-site': 'Last seen at home: GAdmin last known network shows a non-district WAN IP, and Meraki has never seen it (404).',
  'disabled-lost': 'NHS Chromebook disabled in GAdmin (reported lost Nov 6); its student uses a device from NHS Spares since Nov 9.',
  'e-waste': 'Deprovisioned Chromebooks still in GAdmin (old Dell Chromebooks in Spares).',
  'lab-station-replaced': 'Lab station S9 replaced: the old one is deprovisioned in Google Admin (and not in the record, so S9 is a missing number once NPS has a lab station range); the new one in Computer Lab has no Asset ID and is used since Dec 1.',
  'not-in-record': 'Chromebook enrolled Dec 7 into a class-year OU, missing from the day-one assignments.',
  'lab-station': 'NPS lab stations S1–S24 (ChromeOS Flex laptops): several students a day, long recent-users lists, no apparent user.',
  'shared-desktop': 'NPS library Chromeboxes: walk-up use by many students, no Asset ID.',
  'kiosk': 'Hall-pass kiosks: active every school day, no recent users (kiosk sessions are not reported).',
  'display': 'Display Chromeboxes: active every school day, no users; one is found on Meraki only by its Ethernet MAC.',
  'transition': 'Transition Academy students (NHS, taught at NPS) with Chromebooks in NPS/Students/Transition and older class years.',
  'nes-assigned': 'NES: grades 3–4 have Chromebooks; K–2 students exist with no device (nothing is assigned below grade 3).',
  'nes-spare': 'NES spares sitting in the NES/Students OU (NES has no loaner OU).',
  'nhs-loaner-sloppy': 'NHS loaners: invented NHS-L numbers on some, blank on others, and one number on two devices.',
  'nhs-library-unnumbered': 'NHS library Chromebooks with no Asset ID at all (NHS numbering is still open).',
  'staff-chromebook': 'Staff Chromebooks in Faculty OUs, one idle.',
  'unmanaged-sign-in': 'A personal (unmanaged) account in GAdmin recent users, which carries no email.',
  'no-outside-record': 'Devices with no GAdmin or PDQ record (an interactive panel, a desktop not in PDQ), present only in the day-one assignments.',
  'staff-laptop': 'Windows staff laptop named by its school\'s convention, last used by its person.',
  'hostname-cut-15': 'PDQ hostname cut at 15 characters by Windows; the full typed name survives only in AD deviceName.',
  'nes-hand-cut': 'NES hostname with the surname hand-cut to 7 letters.',
  'hostname-pattern-break': 'PDQ hostname that breaks its school\'s convention.',
  'pdq-name-differs': 'Same person, strings differ: hostname surname vs a username with two first-name letters.',
  'pdq-other-user': 'Staff laptop last used by a different staff member.',
  'renamed-laptop': 'Laptop renamed outside the tool: the day-one record says NPS14-ADAMI, PDQ now says NPS14-STALLARD.',
  'lab-pc-student-logons': 'NHS lab PCs: students sign in as DOMAIN\\<student number>, often several in one last-user list.',
  'sub-loaner': 'Sub loaners: a local account, and a shared tech account.',
  'windows-spare-loaner': 'A Windows spare (no user) and a staff loaner with a two-person last-user list.',
  'shared-pc': 'Shared PCs: a cafeteria all-in-one on a local account, a library desktop.',
  'odd-serial': 'Odd PDQ serials: a VMware server, an HP 10-character serial, a home-built PC\'s placeholder text.',
  'no-school-prefix': 'A Windows laptop still on its factory name, with no school prefix.',
  'pdq-null-mac': 'Newer laptop with no MAC in PDQ, so Meraki cannot be asked.',
  'meraki-online': 'Meraki sees the device now (Online, Wi-Fi): the IP is current.',
  'meraki-offline': 'Meraki last saw the device days ago (Offline): the IP is stale.',
  'meraki-wired': 'Wired client: SSID empty, switch port shown.',
  'meraki-two-networks': 'Seen on two networks; the newest lastSeen wins.',
  'meraki-not-seen': 'Used today but Meraki answers 404 for its GAdmin MAC (input for T25\'s MAC check).',
  'meraki-windows': 'Windows laptop found on Meraki by its PDQ MAC.',
  'meraki-equipment': 'Wi-Fi equipment (a printer, a Promethean panel, a client with no name) that only Meraki knows, found by a typed MAC; the first two have a hostname for the page to offer (T63).',
  'ood-student': 'Out-of-district students (school OOD): Chromebooks in an assumed OOD/Students/<class year> OU, which is invented until T26 settles it.',
  'precision-lab': 'NHS Room 610 CAD lab: Dell Precision 3680 Towers where students sign in as DOMAIN\\<student number>, plus one Precision in each of two other places.',
  'newer-models': 'Every Chromebook is a Dell 11-inch model from 2020 on, two students per school an HP 14-inch. Newer models mixed in: Latitude 7430/7450/5440/5450/3450 for teachers, Chromebook 3120 and Chromebook 11 CC11260 for students.',
};
const caseRefs = new Map(Object.keys(CASE_TEXT).map(k => [k, []]));
function tag(id, ref) { if (!caseRefs.has(id)) throw new Error('unknown case ' + id); caseRefs.get(id).push(ref); }

// ---------- people ----------
const TRANSITION_YEARS = { 'van de Poele': 2025, Noda: 2026, Papis: 2026 };
const P = [];
for (const r of readCsv('f1-students.csv')) {
  const grade = Number(r.Grade_Level), last = r.Last_Name, first = r.First_Name;
  const transition = last in TRANSITION_YEARS;
  const classYear = transition ? TRANSITION_YEARS[last] : CLASS_YEAR_OF_K - grade;
  const ood = r.Placement === 'OOD';
  const school = ood ? 'OOD' : transition ? 'NPS' : grade <= 4 ? 'NES' : grade <= 8 ? 'NPS' : 'NHS';
  P.push({ kind: 'student', first, last, number: r.Student_Number, grade, school, classYear, transition, ood, added: !!r.Added,
    ou: transition ? 'NPS/Students/Transition' : `${school}/Students/${classYear}`, emailYear: classYear, aliases: [], suspended: false });
}
for (const r of readCsv('f1-staff.csv')) {
  P.push({ kind: 'staff', first: r.First_Name, last: r.Last_Name, number: r.Staff_ID, school: r.Home_School, username: r.Username,
    techRole: r.Tech_Role || null, ou: r.Home_School === 'CO' ? 'Central Office' : `${r.Home_School}/Faculty`, aliases: [], suspended: false });
}
const students = P.filter(p => p.kind === 'student');
const staff = P.filter(p => p.kind === 'staff');
const staffBy = Object.fromEntries(staff.map(s => [s.username, s]));

const pickOrder = [...students].sort((a, b) => fnv('pick' + a.number) - fnv('pick' + b.number));
const usedForCase = new Set();
function take(school, grade, n = 1) {
  const out = [];
  for (const p of pickOrder) {
    if (out.length === n) break;
    if (usedForCase.has(p) || p.school !== school || p.grade !== grade || p.transition || p.last === 'Schumacher') continue;
    usedForCase.add(p); out.push(p);
  }
  if (out.length < n) throw new Error(`not enough students in ${school} grade ${grade}`);
  return n === 1 ? out[0] : out;
}
const C = {
  clean: take('NPS', 7, 2), triangle: take('NPS', 6, 3), multi: take('NPS', 8, 4),
  spareUser: take('NPS', 6), idle: take('NPS', 7), stray: take('NPS', 5), loanDone: take('NPS', 5), loanOut: take('NPS', 8),
  repair: take('NPS', 7), leaver: take('NPS', 8), returner: take('NPS', 6), ouDrift: take('NPS', 5),
  retainedSame: take('NPS', 6), retainedChanged: take('NPS', 6), oneOff: take('NPS', 8), friend: take('NPS', 8),
  outside: take('NPS', 7), outsideName: take('NPS', 6), offsite: take('NHS', 10), lost: take('NHS', 11),
};
C.leaver.suspended = true;
C.retainedSame.emailYear = C.retainedSame.classYear - 1;        // OU 2033, email …32
C.retainedChanged.oldEmailYear = C.retainedChanged.classYear - 1;

const taken = new Set();
function claimEmail(local) { const e = `${local}@${DOMAIN}`; if (taken.has(e)) return null; taken.add(e); return e; }
for (const p of students) {
  const yy = y => String(y).slice(2);
  p.email = claimEmail(`${letters(p.first)[0]}${letters(p.last)}${yy(p.emailYear)}`);
  if (!p.email) { p.email = claimEmail(`${letters(p.first).slice(0, 2)}${letters(p.last)}${yy(p.emailYear)}`); tag('email-collision', p); }
  if (!p.email) throw new Error('unresolved email collision for ' + p.number);
  if (p.oldEmailYear) p.aliases.push(claimEmail(`${letters(p.first)[0]}${letters(p.last)}${yy(p.oldEmailYear)}`));
}
for (const s of staff) { s.email = claimEmail(s.username); if (!s.email) throw new Error('staff email taken ' + s.username); }
const byEmail = new Map(P.map(p => [p.email, p]));
tag('returner', C.returner);
const enroller = { NES: staffBy.lmekies.email, NPS: staffBy.astella.email, NHS: staffBy.fvasseur.email, CO: staffBy.becclestone.email };

// ---------- GAdmin org units (made up, in the pattern the tool writes; IDs invented) ----------
// The tool writes <school>/Students/<class year>, <school>/Faculty, Central Office,
// OOD/Students/<class year> and NPS/Students/Transition; the device OUs below are
// plain invented names. The real tree is kept out of git (real-data/).
const OU_PATHS = [
  'Central Office', 'Service Accounts', 'OOD', 'OOD/Students',
  ...Array.from({ length: 13 }, (_, i) => `OOD/Students/${CLASS_YEAR_OF_K - i}`),
  ...['NES', 'NHS', 'NPS'].flatMap(s => [s, `${s}/Admin`, `${s}/Faculty`, `${s}/Students`]),
  ...[2035, 2036, 2037, 2038, 2039, 2040, 2041].map(y => `NES/Students/${y}`),
  ...[2027, 2028, 2029, 2030].map(y => `NHS/Students/${y}`),
  ...['Loaners', 'Library', 'Spares', 'Kiosks', 'Testing'].map(n => `NHS/Students/${n}`),
  ...[2031, 2032, 2033, 2034].map(y => `NPS/Students/${y}`),
  ...['Computer Lab', 'Desktops', 'Desktops/Library', 'Library Loaners', 'Repair Loaners', 'Testing',
    'Spares', 'Kiosks', 'Displays', 'Transition'].map(n => `NPS/Students/${n}`),
];
const ouId = p => 'id:03' + hexOf('ou:' + p, 12);
// A district file can rename the device OUs above (a rename covers the OUs
// under it) and add OUs no case uses; IDs stay those of the sample paths.
const RENAMES = Object.entries(DIST.ouRename || {}).sort((a, b) => b[0].length - a[0].length);
const OUR = p => { for (const [a, b] of RENAMES) if (p === a || p.startsWith(a + '/')) return b + p.slice(a.length); return p; };
const orgunits = [...OU_PATHS, ...(DIST.extraOUs || []).filter(p => !OU_PATHS.map(OUR).includes(p))].map(p => {
  const shown = OU_PATHS.includes(p) ? OUR(p) : p;
  const parts = shown.split('/'); const parent = parts.length > 1 ? '/' + parts.slice(0, -1).join('/') : '/';
  const parentId = parent === '/' ? 'id:03root00000000' : ouId((OU_PATHS.find(q => OUR(q) === parent.slice(1)) || parent.slice(1)));
  return { kind: 'admin#directory#orgUnit', name: parts[parts.length - 1], orgUnitPath: '/' + shown, orgUnitId: ouId(p),
    parentOrgUnitPath: parent, parentOrgUnitId: parentId, blockInheritance: false };
});
const ouSet = new Set(OU_PATHS);

// ---------- ChromeOS devices ----------
const MODELS = {
  cb3110: { model: 'Dell Chromebook 3110', len: 7, aue: '2031-06-01', mfr: 'Dell' },
  cb3110f: { model: 'Dell Chromebook 3110 2-in-1', len: 7, aue: '2031-06-01', mfr: 'Dell' },
  cb3120: { model: 'Dell Chromebook 3120', len: 7, aue: '2033-06-01', mfr: 'Dell' },
  cb3120f: { model: 'Dell Chromebook 3120 2-in-1', len: 7, aue: '2033-06-01', mfr: 'Dell' },
  cc11260: { model: 'Dell Chromebook 11 CC11260', len: 7, aue: '2035-06-01', mfr: 'Dell' },
  cb3100: { model: 'Dell Chromebook 3100', len: 7, aue: '2029-06-01', mfr: 'Dell' },
  cb3100f: { model: 'Dell Chromebook 3100 2-in-1', len: 7, aue: '2029-06-01', mfr: 'Dell' },
  c1126m: { model: 'Dell Chromebook 11 C1126M', len: 7, aue: '2036-06-01', mfr: 'Dell' },
  c1126mf: { model: 'Dell Chromebook 11 C1126M 2-in-1', len: 7, aue: '2036-06-01', mfr: 'Dell' },
  hp14: { model: 'HP Chromebook 14 G7', len: 10, aue: '2031-06-01', mfr: 'HP' },   // AUE unconfirmed: sources say 2029-06 or 2031-06
  lenovo: { model: 'Lenovo 100e Chromebook Gen 3', len: 8, aue: '2031-06-01', mfr: 'Lenovo' },
  hp: { model: 'HP Chromebook 11 G9 EE', len: 10, aue: '2031-06-01', mfr: 'HP' },
  flex: { model: 'Latitude 3410', len: 7, aue: null, mfr: 'Dell' },                 // ChromeOS Flex lab station
  asus: { model: 'ASUS Chromebox 5', len: 12, aue: '2032-06-01', mfr: 'ASUSTek', ethernet: true },
  acer: { model: 'Acer Chromebox CXI5', len: 22, aue: '2032-06-01', mfr: 'Acer', ethernet: true },
};
const serials = new Set();
function newSerial(seed, len) {
  for (let i = 0; ; i++) {
    const r = rng(`serial:${seed}:${i}`); let s = 'FX';
    while (s.length < len) s += ALNUM[Math.floor(r() * ALNUM.length)];
    if (!serials.has(s)) { serials.add(s); return s; }
  }
}
const D = [];
// 2026-12-11 (Jake): every Chromebook is an 11-inch Dell model from the last six years (2020 on), except two students per school on an HP 14-inch.
const LEGACY = new Set(['cb3110', 'cb3110f', 'cb3120', 'cb3120f', 'cc11260', 'lenovo', 'hp']);
const DELL11 = ['cb3100', 'cb3110', 'cb3110', 'cb3120', 'cb3120', 'cc11260', 'c1126m'];
const DELL11_2IN1 = ['cb3100f', 'cb3110f', 'cb3120f', 'c1126mf'];
function dellFor(o) { const pool = o.school === 'NES' ? DELL11_2IN1 : DELL11; return pool[fnv('dell:' + o.key) % pool.length]; }
function cb(o) {
  if (LEGACY.has(o.model)) o = { ...o, model: dellFor(o) };
  const m = MODELS[o.model];
  const d = { status: 'ACTIVE', usage: [], extra: [], cases: [], inRecord: true, ...o };
  d.serial = newSerial(o.key, m.len);
  if (!ouSet.has(d.ou)) throw new Error('unknown OU ' + d.ou);
  if (d.annotatedUser === undefined) d.annotatedUser = enroller[d.school];
  if (d.annotatedUser === enroller[d.school] && d.role === 'assigned') d.enrollerAnno = true;
  for (const c of d.cases) tag(c, d);
  D.push(d); return d;
}
const feb = p => `${p.first} ${p.last} (${p.grade - 1})`;    // the Feb 2026 prototype's form, written a grade ago
const daily = (who, from, to, extra = {}) => ({ who, from, to, ...extra });

// Assigned student Chromebooks
const specialAssigned = new Map();   // person -> overrides
const swapFrom = { clean: '2026-11-02', triangle: '2026-11-09', multi: '2026-11-04' };
for (const [k, group] of [['clean', C.clean], ['triangle', C.triangle], ['multi', C.multi]]) {
  group.forEach((p, i) => {
    const user = k === 'clean' ? group[1 - i] : group[(i + 1) % group.length];
    specialAssigned.set(p, { usage: [daily(p.email, FIRST_DAY, addDays(swapFrom[k], -1)), daily(user.email, swapFrom[k])], cases: [`${k}-swap`] });
  });
}
specialAssigned.set(C.spareUser, { usage: [daily(C.spareUser.email, FIRST_DAY, '2026-11-12')], notes: 'Screen cracked Nov 13', cases: ['spare-in-use'] });
specialAssigned.set(C.idle, { usage: [daily(C.idle.email, FIRST_DAY, '2026-10-29')], cases: ['idle'] });
specialAssigned.set(C.stray, { usage: [daily(C.stray.email, FIRST_DAY, '2026-11-27'), daily(C.stray.email, '2026-12-07')],
  extra: [['2026-12-01', null, 4], ['2026-12-03', null, 3]], strays: false, cases: ['stray-days'] });
specialAssigned.set(C.repair, { usage: [daily(C.repair.email, FIRST_DAY, '2026-11-19')], cases: ['repair-loan'] });
specialAssigned.set(C.leaver, { usage: [daily(C.leaver.email, FIRST_DAY, '2026-11-17')], cases: ['leaver'] });
specialAssigned.set(C.ouDrift, { ou: 'NPS/Students/2033', cases: ['ou-drift'] });
specialAssigned.set(C.oneOff, { extra: [[YESTERDAY, C.friend.email, 6]], cases: ['one-off-sign-in'] });
specialAssigned.set(C.outside, { annotatedUser: feb(C.outsideName), cases: ['outside-annotated-user'] });
specialAssigned.set(C.offsite, { offsite: true, cases: ['off-site', 'meraki-not-seen'] });
specialAssigned.set(C.lost, { status: 'DISABLED', usage: [daily(C.lost.email, FIRST_DAY, '2026-11-06')], notes: 'Reported lost 2026-11-06', cases: ['disabled-lost'] });
specialAssigned.set(C.retainedChanged, { seedEmail: C.retainedChanged.aliases[0], cases: ['email-changed'] });
specialAssigned.set(C.retainedSame, { cases: ['retained-same-email'] });

const assignedBy = new Map();
const HP14 = new Set();   // two ordinary students per school on an HP 14-inch
for (const sch of ['NES', 'NPS', 'NHS', 'OOD']) {
  students.filter(p => p.school === sch && p.grade >= 3 && !p.transition && p !== C.returner && !usedForCase.has(p) && !specialAssigned.has(p))
    .sort((a, b) => fnv('hp14' + a.number) - fnv('hp14' + b.number)).slice(0, 2).forEach(p => HP14.add(p));
}
for (const p of students) {
  if (p.grade < 3 || p === C.returner) continue;
  let model = HP14.has(p) ? 'hp14' : 'cb3110';   // 'cb3110' is a placeholder: cb() picks the Dell model
  const r = rng('anno:' + p.number);
  const sp = specialAssigned.get(p) || {};
  let annotatedUser;
  if (p.school === 'NPS' && !p.transition && r() < 0.5) annotatedUser = feb(p);
  else if (p.school === 'NHS' && r() < 0.15) annotatedUser = null;
  const d = cb({ key: 'assigned:' + p.number, model, school: p.school, ou: p.ou, role: 'assigned', assigned: p.email,
    usage: [daily(p.email)], ...(annotatedUser !== undefined ? { annotatedUser } : {}), ...sp,
    cases: [...(sp.cases || []), ...(p.transition ? ['transition'] : []), ...(p.school === 'NES' ? ['nes-assigned'] : []), ...(p.ood ? ['ood-student'] : []), ...(p.added ? ['newer-models'] : [])] });
  assignedBy.set(p, d);
}
for (const p of students.filter(p => p.school === 'NES' && p.grade < 3).slice(0, 2)) tag('nes-assigned', p);
tag('enroller-as-annotated-user', D.find(d => d.enrollerAnno && !d.cases.length));
tag('feb-prototype-annotated-user', D.find(d => d.school === 'NPS' && /\(\d+\)$/.test(d.annotatedUser || '') && !d.cases.length));

// NPS loaners, lab stations and the rest
for (let n = 1; n <= 25; n++) {
  const r = rng('L' + n); const usage = [];
  const cases = [];
  if (n === 3) { usage.push(daily(C.loanDone.email, '2026-11-30', '2026-12-04', { p: 1, weekend: 0.5 })); cases.push('library-loan'); }
  else if (n === 7) { usage.push(daily(C.loanOut.email, '2026-12-07', YESTERDAY, { p: 1 })); cases.push('library-loan', 'meraki-online'); }
  else if (n === 12) { usage.push(daily(C.returner.email, '2026-12-01', YESTERDAY, { p: 1 })); cases.push('returner'); }
  else if (r() < 0.3) { const from = pick(r, DAYS.filter(schoolDay)); const who = pick(r, students.filter(s => s.school === 'NPS' && !usedForCase.has(s))); usage.push(daily(who.email, from, addDays(from, int(r, 1, 6)), { p: 1 })); }
  cb({ key: 'L' + n, model: 'cb3110', school: 'NPS', ou: 'NPS/Students/Library Loaners', role: 'library loaner', assetId: 'L' + n, usage, strays: false, cases });
}
for (let n = 1; n <= 25; n++) {
  const r = rng('R' + n); const usage = []; const cases = [];
  if (n === 5) { usage.push(daily(C.repair.email, '2026-11-20')); cases.push('repair-loan'); }
  else if (r() < 0.2) { const from = pick(r, DAYS.filter(schoolDay)); const who = pick(r, students.filter(s => s.school === 'NPS' && !usedForCase.has(s))); usage.push(daily(who.email, from, addDays(from, int(r, 3, 10)))); }
  cb({ key: 'R' + n, model: 'cb3110', school: 'NPS', ou: 'NPS/Students/Repair Loaners', role: 'repair loaner', assetId: 'R' + n, usage, strays: false, cases });
}
const labPool = students.filter(s => s.school === 'NPS' && !s.suspended && !s.transition);
for (let n = 1; n <= 24; n++) {
  const cases = n <= 3 ? ['lab-station', 'meraki-online'] : n === 4 ? ['lab-station'] : [];
  if (n === 9) {
    cb({ key: 'S9-old', model: 'flex', school: 'NPS', ou: 'NPS/Students/Computer Lab', role: 'lab station', assetId: 'S9', status: 'DEPROVISIONED', pattern: 'lab', to: '2026-11-25', annotatedUser: null, cases: ['lab-station-replaced'] });
    cb({ key: 'S9-new', model: 'flex', school: 'NPS', ou: 'NPS/Students/Computer Lab', role: 'lab station', assetId: null, pattern: 'lab', from: '2026-12-01', annotatedUser: null, enrolled: '2026-11-30', cases: ['lab-station-replaced'] });
    continue;
  }
  cb({ key: 'S' + n, model: 'flex', school: 'NPS', ou: 'NPS/Students/Computer Lab', role: 'lab station', assetId: 'S' + n, pattern: 'lab', annotatedUser: null, cases });
}
cb({ key: 'spare-in-use', model: 'cb3110', school: 'NPS', ou: 'NPS/Students/Spares', role: 'spare', usage: [daily(C.spareUser.email, '2026-11-16')], cases: ['spare-in-use'] });
cb({ key: 'returner-old', model: 'cb3110', school: 'NPS', ou: 'NPS/Students/Spares', role: 'spare', usage: [daily(C.returner.email, FIRST_DAY, '2026-10-30')], notes: 'Collected when student left', cases: ['returner'] });
for (let n = 1; n <= 5; n++) cb({ key: 'nps-spare-' + n, model: 'cb3110', school: 'NPS', ou: 'NPS/Students/Spares', role: 'spare' });
for (let n = 1; n <= 2; n++) cb({ key: 'ewaste-' + n, model: 'hp', school: 'NPS', ou: 'NPS/Students/Spares', role: 'spare', status: 'DEPROVISIONED', annotatedUser: null, notes: 'E-waste: battery swollen', cases: ['e-waste'] });
cb({ key: 'new-enrolled', model: 'cb3110', school: 'NPS', ou: 'NPS/Students/2032', role: 'assigned', inRecord: false, enrolled: '2026-12-07', cases: ['not-in-record'] });
for (let n = 1; n <= 4; n++) cb({ key: 'nps-desk-' + n, model: 'asus', school: 'NPS', ou: 'NPS/Students/Desktops/Library', role: 'lab station', pattern: 'lab', labP: 0.6, annotatedUser: null, annotatedLocation: 'NPS Library', cases: n === 1 ? ['shared-desktop'] : [] });
for (let n = 1; n <= 2; n++) cb({ key: 'nps-kiosk-' + n, model: 'asus', school: 'NPS', ou: 'NPS/Students/Kiosks', role: 'kiosk', pattern: 'fixed', annotatedUser: null, annotatedLocation: n === 1 ? 'NPS Main Office' : 'NPS Library', cases: n === 1 ? ['kiosk', 'meraki-wired'] : ['kiosk'] });
for (let n = 1; n <= 2; n++) cb({ key: 'nps-display-' + n, model: 'acer', school: 'NPS', ou: 'NPS/Students/Displays', role: 'kiosk', pattern: 'fixed', annotatedUser: null, annotatedLocation: n === 1 ? 'NPS Cafeteria' : 'NPS Gym', cases: ['display'] });
cb({ key: 'nhs-kiosk-1', model: 'asus', school: 'NHS', ou: 'NHS/Students/Kiosks', role: 'kiosk', pattern: 'fixed', annotatedUser: null, cases: ['kiosk'] });

// NHS loaners, library, replacements
const nhsPool = students.filter(s => s.school === 'NHS' && !usedForCase.has(s));
for (let n = 1; n <= 12; n++) {
  const r = rng('nhs-loaner-' + n); const usage = [];
  if (r() < 0.5) { const from = pick(r, DAYS.filter(schoolDay)); usage.push(daily(pick(r, nhsPool).email, from, addDays(from, int(r, 2, 7)), { p: 1 })); }
  const assetId = n <= 7 ? `NHS-L${pad2(n)}` : n === 12 ? 'NHS-L03' : null;
  const d = cb({ key: 'nhs-loaner-' + n, model: 'lenovo', school: 'NHS', ou: 'NHS/Students/Loaners', role: 'library loaner', assetId, usage, strays: false,
    annotatedUser: r() < 0.5 ? null : undefined, cases: n === 3 || n === 12 || n === 9 ? ['nhs-loaner-sloppy'] : [] });
  if (n === 4) { d.extra.push(['2026-12-02', '@unmanaged', 25]); d.cases.push('unmanaged-sign-in'); tag('unmanaged-sign-in', d); }
}
for (let n = 1; n <= 6; n++) cb({ key: 'nhs-lib-' + n, model: 'hp', school: 'NHS', ou: 'NHS/Students/Library', role: 'library loaner', annotatedUser: null, cases: n === 1 ? ['nhs-library-unnumbered'] : [] });
cb({ key: 'nhs-repl-1', model: 'lenovo', school: 'NHS', ou: 'NHS/Students/Spares', role: 'spare', usage: [daily(C.lost.email, '2026-11-09')], cases: ['disabled-lost'] });
for (let n = 2; n <= 4; n++) cb({ key: 'nhs-repl-' + n, model: 'lenovo', school: 'NHS', ou: 'NHS/Students/Spares', role: 'spare' });
for (let n = 1; n <= 2; n++) cb({ key: 'nes-spare-' + n, model: 'cb3110f', school: 'NES', ou: 'NES/Students', role: 'spare', cases: n === 1 ? ['nes-spare'] : [] });

// Staff Chromebooks
for (const [u, idle] of [['chorner', true], ['mkrack', false], ['hschmitz', false]]) {
  const s = staffBy[u];
  cb({ key: 'staff-cb:' + u, model: 'cb3110', school: s.school, ou: s.ou, role: 'assigned', assigned: s.email,
    usage: idle ? [daily(s.email, FIRST_DAY, '2026-10-28')] : [daily(s.email)], cases: idle ? ['staff-chromebook', 'idle'] : ['staff-chromebook'] });
}

// ---------- usage truth, then the GAdmin views of it ----------
function buildDays(d) {
  const r = rng('usage:' + d.serial); const rows = [];
  for (const day of DAYS) {
    const sd = schoolDay(day);
    if (d.pattern === 'fixed') { if (sd) rows.push([day, null, int(r, 400, 480)]); continue; }
    if (d.pattern === 'lab') {
      if (sd && day >= (d.from || FIRST_DAY) && day <= (d.to || YESTERDAY) && r() < (d.labP || 0.75)) {
        for (let k = int(r, 2, 5); k > 0; k--) rows.push([day, pick(r, labPool).email, int(r, 25, 45)]);
      }
      continue;
    }
    let used = false, inRange = false;
    for (const u of d.usage) {
      if (day < (u.from || FIRST_DAY) || day > (u.to || YESTERDAY)) continue;
      inRange = true;
      const p = sd ? (u.p ?? 0.92) : (u.weekend ?? 0.15);
      if (r() < p) { rows.push([day, u.who, sd ? int(r, 90, 320) : int(r, 20, 120)]); used = true; }
    }
    if (!used && inRange && sd && d.strays !== false && r() < 0.03) rows.push([day, null, int(r, 2, 8)]);
  }
  rows.push(...d.extra);
  return rows.map((x, i) => [x, i]).sort((a, b) => (a[0][0] < b[0][0] ? -1 : a[0][0] > b[0][0] ? 1 : a[1] - b[1])).map(x => x[0]);
}
const usageTruth = {};
const lastLogin = new Map();
const SUBNET = { NES: 10, NPS: 20, NHS: 30, CO: 40, OOD: 50 };
const gadminDevices = D.map(d => {
  const m = MODELS[d.model];
  const rows = d.status === 'DEPROVISIONED' && !d.pattern ? [] : buildDays(d);
  usageTruth[d.serial] = rows;
  const atr = new Map();
  for (const [day, , min] of rows) if (day >= WINDOW_START) atr.set(day, (atr.get(day) || 0) + min);
  const lastIdx = new Map();
  rows.forEach(([day, who], i) => { if (who) { lastIdx.set(who, i); if (who !== '@unmanaged' && (!lastLogin.has(who) || lastLogin.get(who) < day)) lastLogin.set(who, day); } });
  const recentUsers = [...lastIdx].sort((a, b) => b[1] - a[1]).slice(0, 100)
    .map(([who]) => (who === '@unmanaged' ? { type: 'USER_TYPE_UNMANAGED' } : { type: 'USER_TYPE_MANAGED', email: who }));
  const r = rng('dev:' + d.serial);
  const lastDay = rows.length ? rows[rows.length - 1][0] : addDays(FIRST_DAY, -int(r, 20, 200));
  const enrolled = d.enrolled || `2024-08-${pad2(int(r, 12, 28))}`;
  const wifi = '02f1' + hexOf('mac:' + d.serial, 8);
  d.wifiMac = wifi; if (m.ethernet) d.ethMac = '02f2' + hexOf('eth:' + d.serial, 8);
  const ip = `10.${SUBNET[d.school]}.${int(r, 0, 31)}.${int(r, 2, 254)}`;
  const out = {
    kind: 'admin#directory#chromeosdevice', etag: `"${hexOf('etag:' + d.serial, 27)}"`,
    deviceId: [8, 4, 4, 4, 12].map((n, i) => hexOf(`id:${d.serial}:${i}`, n)).join('-'),
    serialNumber: d.serial, status: d.status, lastSync: `${lastDay}T${pad2(int(r, 12, 20))}:${pad2(int(r, 0, 59))}:${pad2(int(r, 0, 59))}.${String(int(r, 0, 999)).padStart(3, '0')}Z`,
    annotatedUser: d.annotatedUser || undefined, annotatedLocation: d.annotatedLocation || undefined, annotatedAssetId: d.assetId || undefined, notes: d.notes || undefined,
    model: m.model, osVersion: '143.0.7499.62', platformVersion: '16502.42.0 (Official Build) stable-channel', firmwareVersion: `Google_Board.${int(r, 13000, 15999)}.${int(r, 100, 400)}.0`,
    macAddress: wifi, ethernetMacAddress: d.ethMac, orgUnitPath: '/' + OUR(d.ou), orgUnitId: ouId(d.ou),
    lastEnrollmentTime: `${enrolled}T${pad2(int(r, 13, 19))}:${pad2(int(r, 0, 59))}:00.000Z`, bootMode: 'Verified',
    recentUsers: recentUsers.length ? recentUsers : undefined,
    activeTimeRanges: atr.size ? [...atr].sort().map(([date, min]) => ({ activeTime: min * 60000, date })) : undefined,
    lastKnownNetwork: d.offsite ? [{ ipAddress: '192.168.1.23', wanIpAddress: HOME_WAN }] : [{ ipAddress: ip, wanIpAddress: DISTRICT_WAN }],
    autoUpdateExpiration: m.aue ? String(Date.parse(m.aue + 'T00:00:00Z')) : undefined, // deprecated in the API
    autoUpdateThrough: m.aue ? m.aue + 'T00:00:00Z' : undefined, // format not documented by Google; assumed ISO
  };
  d.lastDay = lastDay;
  return JSON.parse(JSON.stringify(out));   // drops undefined fields, as the API omits empty ones
});

// ---------- GAdmin users ----------
const gadminUsers = P.map(p => {
  const r = rng('user:' + p.email);
  const entry = p.kind === 'student' ? Math.max(2014, p.classYear - 13) : 2010 + int(r, 0, 14);
  const ll = lastLogin.get(p.email) || (p.kind === 'staff' ? YESTERDAY : null);
  return JSON.parse(JSON.stringify({
    kind: 'admin#directory#user', id: '1' + digitsOf('uid:' + p.email, 20), primaryEmail: p.email,
    name: { givenName: p.first, familyName: p.last, fullName: `${p.first} ${p.last}` },
    isAdmin: false, suspended: p.suspended, suspensionReason: p.suspended ? 'ADMIN' : undefined, archived: false,
    orgUnitPath: '/' + OUR(p.ou), aliases: p.aliases.length ? p.aliases : undefined,
    externalIds: [{ value: p.number, type: 'organization' }],
    creationTime: `${entry}-08-${pad2(int(r, 10, 28))}T14:${pad2(int(r, 0, 59))}:00.000Z`,
    lastLoginTime: ll ? `${ll}T${pad2(int(r, 12, 21))}:${pad2(int(r, 0, 59))}:${pad2(int(r, 0, 59))}.000Z` : '1970-01-01T00:00:00.000Z',
    includeInGlobalAddressList: true,
  }));
});

// ---------- IIQ users (Incident IQ v1 user records, read-only) ----------
// Field names from IIQ's user record (UserId, FirstName, LastName, Email, Username,
// SchoolIdNumber, Grade, LocationId, LocationName, RoleId, RoleName, IsActive,
// IsDeleted). Location names, role names, the Username form and the Grade text
// ("K", "1" … "12", blank for staff) are assumed until checked in the real IIQ.
const guid = seed => [8, 4, 4, 4, 12].map((n, i) => hexOf(`${seed}:${i}`, n)).join('-');
// The names come from the district file's schools (Management → Schools' IIQ location name; the school's own name when
// it gives none), so no district's real names sit in the generator.
const IIQ_LOCATIONS = Object.fromEntries((DIST.schools || []).map(s => [s.code, s.iiqLocation || s.name]));
const iiqUsers = P.map(p => {
  const r = rng('iiq:' + p.email);
  return {
    UserId: guid('iiq-user:' + p.email), IsDeleted: false, IsActive: !p.suspended,
    CreatedDate: `20${int(r, 18, 25)}-08-${pad2(int(r, 10, 28))}T12:00:00Z`, ModifiedDate: `${addDays(TODAY, -int(r, 1, 60))}T06:00:00Z`,
    FirstName: p.first, LastName: p.last, Email: p.email, Username: p.email.split('@')[0],
    SchoolIdNumber: p.number, Grade: p.kind === 'student' ? (p.grade === 0 ? 'K' : String(p.grade)) : '',
    LocationId: guid('iiq-location:' + p.school), LocationName: IIQ_LOCATIONS[p.school],
    RoleId: guid('iiq-role:' + p.kind), RoleName: p.kind === 'student' ? 'Student' : 'Staff',
  };
});

// ---------- PDQ (legacy v1 REST field names) ----------
const PDQ_MODELS = {
  7440: { model: 'Latitude 7440', family: 'Latitude', chassis: ['Notebook', 'Convertible'] },
  7420: { model: 'Latitude 7420', family: 'Latitude', chassis: ['Notebook'] },
  7430: { model: 'Latitude 7430', family: 'Latitude', chassis: ['Notebook'] },
  7450: { model: 'Latitude 7450', family: 'Latitude', chassis: ['Notebook'] },
  5430: { model: 'Latitude 5430', family: 'Latitude', chassis: ['Notebook'] },
  5440: { model: 'Latitude 5440', family: 'Latitude', chassis: ['Notebook'] },
  5450: { model: 'Latitude 5450', family: 'Latitude', chassis: ['Notebook'] },
  3440: { model: 'Latitude 3440', family: 'Latitude', chassis: ['Notebook'] },
  3450: { model: 'Latitude 3450', family: 'Latitude', chassis: ['Notebook'] },
  p3680: { model: 'Precision 3680 Tower', family: 'Precision', chassis: ['Tower'] },
  p3660: { model: 'Precision 3660 Tower', family: 'Precision', chassis: ['Tower'] },
  p3460: { model: 'Precision 3460 SFF', family: 'Precision', chassis: ['Space-Saving'] },
  p3280: { model: 'Precision 3280 Compact', family: 'Precision', chassis: ['Desktop'] },
  p5860: { model: 'Precision 5860 Tower', family: 'Precision', chassis: ['Tower'] },
  14: { model: 'Dell Pro 14 Plus PB14250', family: 'Dell Pro Laptops', chassis: ['Convertible', 'Notebook'], newer: true },
  opti: { model: 'OptiPlex 7010', family: 'OptiPlex', chassis: ['Space-Saving', 'Desktop'] },
  aio: { model: 'OptiPlex 7410 All-in-One', family: 'OptiPlex', chassis: ['All in One'] },
};
const AD_SCHOOL = { NES: 'NES', NPS: 'NPS', NHS: 'NHS', CO: 'Central Office' };
const pdqDevices = []; const pdqBy = {};
const userCase = (u, r) => { const v = int(r, 0, 2); return v === 0 ? u : v === 1 ? u[0].toUpperCase() + u.slice(1) : u.slice(0, 1).toUpperCase() + u[1].toUpperCase() + u.slice(2); };
const iso6 = (day, r) => `${day}T${pad2(int(r, 11, 21))}:${pad2(int(r, 0, 59))}:${pad2(int(r, 0, 59))}.${String(int(r, 0, 999999)).padStart(6, '0')}Z`;
function pdq(o) {
  const r = rng('pdq:' + o.key);
  const pm = PDQ_MODELS[o.tok] || o.pm;
  const serial = o.serial || newSerial('pdq:' + o.key, 7);
  serials.add(serial);
  const online = o.online ?? r() < 0.6;
  const last = o.lastUser === undefined ? null : o.lastUser;
  const mac = o.noMac || (pm.newer && r() < 0.4 && o.noMac !== false) ? null : ('02:F1:' + hexOf('pmac:' + o.key, 8).toUpperCase().match(/../g).join(':'));
  const rec = {
    id: 'dvc_' + hexOf('dvc:' + o.key, 32), name: o.name, hostname: o.name + '.' + HOST_DOMAIN, serialNumber: serial,
    model: pm.model, manufacturer: o.mfr || 'Dell Inc.', family: pm.family, chassis: o.chassis || pick(r, pm.chassis),
    currentUser: online && last ? (o.currentUser ?? last) : null, lastUser: last,
    lastSeenAt: iso6(online ? TODAY : addDays(TODAY, -int(r, 1, 6)), r), isOnline: online, macAddress: mac, biosAssetTag: null,
    activeDirectory: [{ distinguishedName: `CN=${o.name},OU=${o.adSub},OU=Computers,OU=${AD_SCHOOL[o.school]},${DIST.adBase}`,
      deviceName: (o.typed || o.name) + '.' + HOST_DOMAIN }],
    osFullName: o.os || 'Microsoft Windows 11 Enterprise', servicePack: o.os ? null : pick(r, ['24H2', '25H2', '25H2']), osVersion: o.os ? '10.0.20348.4405' : '10.0.26200.9711',
    memory: pick(r, [8, 16, 16, 32]), insertedAt: iso6(`202${int(r, 3, 5)}-0${int(r, 1, 9)}-1${int(r, 0, 9)}`, r), updatedAt: iso6(TODAY, r),
  };
  pdqDevices.push(rec); pdqBy[o.key] = { rec, ...o };
  for (const c of o.cases || []) tag(c, { serial, role: o.role, name: o.name, assigned: o.assigned });
  return rec;
}
const cut15 = s => s.slice(0, 15);
const SURNAME = s => letters(s.last).toUpperCase();
const staffTok = { becclestone: 7440, sdomenicali: 7440, zbrown: 7440, lmontezemolo: 14, lmekies: 14, akomatsu: 7440, hschmitz: 14, jwheatley: 7440, bbozzi: 7420,
  astella: 7440, jvowles: 14, chorner: 7440, pbonnington: 7440, radami: 14, tstallard: 14, wjoseph: 14, fvasseur: 7440, gplambiase: 7440,
  oszafnauer: 7440, mkrack: 7440, xmarcos: 7440, aseidl: 7440, hbird: 7440, gjego: 7420 };
const newerStaff = [];
for (const s of staff) {
  if (s.username === 'tstallard') continue;               // gets Adami's renamed laptop
  if (!staffTok[s.username]) newerStaff.push(s);
  const tok = staffTok[s.username] || [7430, 7450, 5430, 5440, 5450, 3440, 3450][fnv('tok' + s.username) % 7]; const r = rng('host:' + s.username);
  let typed, cases = ['staff-laptop'];
  if (s.school === 'NES') { typed = `NES${tok}-${SURNAME(s).slice(0, 7)}`; if (SURNAME(s).length > 7) cases.push('nes-hand-cut'); }
  else if (s.school === 'NPS') typed = `NPS${tok}-${SURNAME(s)}`;
  else if (s.school === 'NHS') typed = `NHS${tok}-${letters(s.first)[0].toUpperCase()}${SURNAME(s)}`;
  else typed = `CO-${SURNAME(s)}${tok}`;
  if (s.username === 'mkrack') { typed = 'NHS-KRACK'; cases.push('hostname-pattern-break'); }
  if (s.username === 'aseidl') { typed = 'NHSLAT-ASEIDL'; cases.push('hostname-pattern-break'); }
  if (s.username === 'zbrown') { typed = 'CO7440-BROWN'; cases.push('hostname-pattern-break'); }
  const name = cut15(typed); if (typed.length > 15) cases.push('hostname-cut-15');
  let lastUser = `${NB}${userCase(s.username, r)}`;
  if (s.username === 'hbird') { lastUser = NB + 'gjego'; cases.push('pdq-other-user'); }
  if (s.username === 'gplambiase') cases.push('pdq-name-differs');
  if (s.username === 'astella') cases.push('meraki-windows');
  const o = { key: 'staff:' + s.username, name, typed: typed.length > 15 ? typed[0] + typed.slice(1).replace(/-([A-Z])([A-Z]+)/, (_, a, b) => '-' + a + b.toLowerCase()) : undefined,
    tok, school: s.school, adSub: 'Staff Laptops', role: 'assigned', assigned: s.email, lastUser, cases: staffTok[s.username] ? cases : [...cases, 'newer-models'] };
  if (s.username === 'astella') { o.online = true; o.noMac = false; }
  if (s.username === 'wjoseph') { o.noMac = true; o.cases.push('pdq-null-mac'); }
  pdq(o);
}
pdq({ key: 'renamed', name: 'NPS14-STALLARD', tok: 14, school: 'NPS', adSub: 'Staff Laptops', role: 'assigned', assigned: staffBy.radami.email,
  seedHostname: 'NPS14-ADAMI', lastUser: NB + 'TStallard', cases: ['renamed-laptop'] });
const nhsLabUsers = students.filter(s => s.school === 'NHS');
for (const [room, n] of [[605, 3], [606, 2], [607, 1]]) for (let i = 1; i <= n; i++) {
  const r = rng(`lab:${room}:${i}`); const k = int(r, 1, 4);
  const users = Array.from({ length: k }, () => `${NB}${pick(r, nhsLabUsers).number}`);
  pdq({ key: `lab:${room}:${i}`, name: `NHS${room}-${pad2(i)}`, pm: PDQ_MODELS.opti, school: 'NHS', adSub: 'Labs', role: 'lab station', lastUser: users.join(', '),
    currentUser: users[users.length - 1], cases: room === 605 && i === 1 ? ['lab-pc-student-logons'] : [] });
}
const nhsCad = students.filter(x => x.school === 'NHS' && x.grade >= 10);
for (let i = 1; i <= 10; i++) {
  const r = rng('lab610:' + i); const k = int(r, 1, 3);
  const users = Array.from({ length: k }, () => `${NB}${pick(r, nhsCad).number}`);
  pdq({ key: 'lab:610:' + i, name: `NHS610-${pad2(i)}`, tok: 'p3680', school: 'NHS', adSub: 'Labs', role: 'lab station', lastUser: users.join(', '), currentUser: users[users.length - 1], cases: ['precision-lab'] });
}
pdq({ key: 'lab:610:teacher', name: 'NHS610-TEACHER', tok: 'p3660', school: 'NHS', adSub: 'Labs', role: 'lab station', lastUser: NB + 'Aseidl', cases: ['precision-lab'] });
pdq({ key: 'nps-stem', name: 'NPS118-STEM01', tok: 'p3460', school: 'NPS', adSub: 'Labs', role: 'lab station', lastUser: NB + 'Vowles', cases: ['precision-lab'] });
pdq({ key: 'nps-media', name: 'NPS-MEDIA-01', tok: 'p3280', school: 'NPS', adSub: 'Labs', role: 'lab station', lastUser: NB + 'Jvowles', cases: ['precision-lab'] });
pdq({ key: 'co-av', name: 'CO-AVEDIT01', tok: 'p5860', school: 'CO', adSub: 'Shared', role: 'lab station', lastUser: NB + 'becclestone', cases: ['precision-lab'] });
pdq({ key: 'sub-nps', name: 'NPSSUB-01', tok: 7420, school: 'NPS', adSub: 'Loaners', role: 'sub loaner', lastUser: 'NPSSUB-01\\sub', cases: ['sub-loaner'] });
pdq({ key: 'sub-nhs', name: 'NHSSUB-01', tok: 7420, school: 'NHS', adSub: 'Loaners', role: 'sub loaner', lastUser: NB + 'nhstech', online: true, cases: ['sub-loaner'] });
pdq({ key: 'spare-nps', name: 'NPS7440-SPARE1', tok: 7440, school: 'NPS', adSub: 'Staff Laptops', role: 'spare', lastUser: null, cases: ['windows-spare-loaner'] });
pdq({ key: 'loaner-nhs', name: 'NHS7440-LOANER1', tok: 7440, school: 'NHS', adSub: 'Loaners', role: 'staff loaner', lastUser: NB + 'Aseidl' + ', ' + NB + 'mkrack', cases: ['windows-spare-loaner'] });
pdq({ key: 'cafe', name: 'NHS-CAFE-01', pm: PDQ_MODELS.aio, school: 'NHS', adSub: 'Shared', role: 'kiosk', lastUser: 'NHS-CAFE-01\\cafe', cases: ['shared-pc'] });
pdq({ key: 'libdesk', name: 'NPS-LIBDESK-01', pm: PDQ_MODELS.opti, school: 'NPS', adSub: 'Shared', role: 'kiosk', lastUser: NB + 'astella', cases: ['shared-pc'] });
pdq({ key: 'server', name: 'CO-APPSRV01', pm: { model: 'VMware20,1', family: 'VMware', chassis: ['Other'] }, mfr: 'VMware, Inc.', school: 'CO', adSub: 'Servers', role: 'server',
  serial: 'FXVMware-56 4d ' + hexOf('vm1', 12).match(/../g).join(' ') + '-' + hexOf('vm2', 16).match(/../g).join(' '), os: 'Microsoft Windows Server 2022 Standard', lastUser: NB + 'becclestone', online: true, noMac: true, cases: ['odd-serial'] });
pdq({ key: 'hp-desk', name: 'CO-FRONTDESK', pm: { model: 'HP EliteDesk 800 G6 Desktop Mini PC', family: 'HP EliteDesk', chassis: ['Desktop'] }, mfr: 'HP', school: 'CO', adSub: 'Shared', role: 'kiosk',
  serial: 'FX' + digitsOf('hpserial', 8), lastUser: NB + 'sdomenicali', cases: ['odd-serial'] });
pdq({ key: 'homebuilt', name: 'NHS-ROBOTICS1', pm: { model: 'To Be Filled By O.E.M.', family: null, chassis: ['Desktop'] }, mfr: 'To Be Filled By O.E.M.', school: 'NHS', adSub: 'Labs', role: 'lab station',
  serial: 'FXTo Be Filled By O.E.M.', lastUser: NB + 'Fvasseur', cases: ['odd-serial'] });
pdq({ key: 'factory', name: 'DESKTOP-FX4K2LM', tok: 14, school: 'NPS', adSub: 'Staff Laptops', role: 'spare', lastUser: 'DESKTOP-FX4K2LM\\admin', cases: ['no-school-prefix'] });

// ---------- Meraki client searches, keyed by lowercase colon MAC ----------
const meraki = {};
const colon = h => h.match(/../g).join(':');
const epoch = (day, r) => Math.floor(Date.parse(`${day}T${pad2(int(r, 12, 20))}:${pad2(int(r, 0, 59))}:00Z`) / 1000);
const NET = { NES: 'L_' + digitsOf('net:NES', 18), NPS: 'L_' + digitsOf('net:NPS', 18), NHS: 'L_' + digitsOf('net:NHS', 18), CO: 'L_' + digitsOf('net:CO', 18) };
const NET_NAME = { NES: 'NES', NPS: 'NPS', NHS: 'NHS', CO: 'Central Office' };
function sighting(key, school, day, { online, wired, staffNet } = {}) {
  const r = rng('sight:' + key + day);
  const apMac = colon('025e' + hexOf('ap:' + school + key, 8));
  return { network: { id: NET[school], name: NET_NAME[school] }, ip: `10.${SUBNET[school]}.${int(r, 32, 63)}.${int(r, 2, 254)}`, ip6: null,
    firstSeen: epoch('2024-09-03', r), lastSeen: epoch(day, r), status: online ? 'Online' : 'Offline',
    ssid: wired ? '' : staffNet ? DIST.ssidStaff : DIST.ssidStudent, switchport: String(int(r, 1, 48)),   // Wi-Fi clients get their AP's port vlan: wired ? 'Devices' : staffNet ? 'Staff' : 'Students',
    recentDeviceMac: apMac, recentDeviceName: wired ? `${school}-SW-${pad2(int(r, 1, 8))}` : `${school}-AP-${int(r, 100, 240)}`, recentDeviceSerial: `Q2FX-${hexOf('aps:' + apMac, 4).toUpperCase()}-${hexOf('apt:' + apMac, 4).toUpperCase()}`,
    description: null, os: null, user: null };
}
function addClient(mac, mfr, records, d) { meraki[mac] = { clientId: 'k' + hexOf('cl:' + mac, 6), mac, manufacturer: mfr, records }; return d; }
const bySerialKey = k => D.find(d => d.key === k);
for (const d of D) {
  const cls = new Set(d.cases);
  // most Chromebooks that were switched on in the last 30 days are on Meraki (about 1 in 25 are unknown to it); online if used yesterday
  const r = rng('mk:' + d.serial);
  const want = cls.has('clean-swap') || cls.has('meraki-online') || (d.lastDay >= WINDOW_START && r() > 0.04);
  if (want && !d.offsite && d.status === 'ACTIVE') addClient(colon(d.wifiMac), MODELS[d.model].mfr, [sighting(d.serial, d.school, d.lastDay, { online: d.lastDay >= YESTERDAY })]);
}
{ const d = assignedBy.get(C.triangle[0]); addClient(colon(d.wifiMac), 'Dell', [sighting(d.serial + 'b', 'NHS', d.lastDay, { online: true }), sighting(d.serial, 'NPS', addDays(d.lastDay, -1), {})]); tag('meraki-two-networks', d); }
{ const d = assignedBy.get(C.leaver); addClient(colon(d.wifiMac), 'Dell', [sighting(d.serial, 'NPS', '2026-11-17', {})]); tag('meraki-offline', d); }
{ const d = bySerialKey('nps-kiosk-1'); addClient(colon(d.ethMac), 'ASUSTek', [sighting(d.serial, 'NPS', YESTERDAY, { online: true, wired: true })]); }
{ const d = bySerialKey('nps-display-1'); addClient(colon(d.ethMac), 'Acer', [sighting(d.serial, 'NPS', YESTERDAY, { online: true, wired: true })]); tag('meraki-wired', d); }
{ const p = pdqBy['staff:astella'].rec; addClient(p.macAddress.toLowerCase(), 'Dell', [sighting(p.serialNumber, 'NPS', TODAY, { online: true, staffNet: true })]); }
// Windows devices: Meraki sees most of them by their PDQ MAC (a laptop PDQ last saw days ago shows Offline)
for (const { rec, ...o } of Object.values(pdqBy)) {
  if (!rec.macAddress || meraki[rec.macAddress.toLowerCase()] || o.cases.includes('meraki-not-seen')) continue;
  const r = rng('mkp:' + rec.serialNumber);
  if (r() < 0.12 || o.school === 'CO' && o.role === 'server') continue;
  addClient(rec.macAddress.toLowerCase(), 'Dell', [sighting(rec.serialNumber, o.school, rec.lastSeenAt.slice(0, 10), { online: rec.isOnline, staffNet: o.adSub === 'Staff Laptops' })]);
}

// Wi-Fi equipment no other system reports (T63): a technician types its MAC when adding it, and the page asks Meraki for its
// hostname. A printer with a description set in Meraki (and a DHCP hostname), a panel that only has a DHCP hostname, and a
// client Meraki knows by MAC alone (nothing to offer). They are in no record; the tests and the self-test add the equipment.
for (const [mac, mfr, school, names, os] of [
  ['02:f1:ee:00:00:01', 'Hewlett Packard', 'NPS', { description: 'NPS-LIB-PRINTER-01', dhcpHostname: 'HP-LJ-M404' }, null],
  ['02:f1:ee:00:00:02', 'Promethean', 'NPS', { description: null, dhcpHostname: 'ActivPanel-112' }, 'Android'],
  ['02:f1:ee:00:00:03', 'Seiko Epson', 'NES', { description: null, dhcpHostname: null }, null],
]) {
  addClient(mac, mfr, [{ ...sighting('eq:' + mac, school, YESTERDAY, { online: true, staffNet: true }), ...names, os }]);
  tag('meraki-equipment', { serial: 'MAC ' + mac, name: `${mfr}${names.description ? ' ' + names.description : names.dhcpHostname ? ' ' + names.dhcpHostname : ' (no name)'}`, role: 'equipment' });
}

// ---------- day-one assignments (the scenario truth T19 imports) ----------
// Every device has a school (ADR-0005 rule 6), so the school is a column here, written from what this generator knows of the device (the OU a
// Chromebook sits in, the school a Windows device is named for) and never worked out again by whoever reads the file.
const assignRows = [['Serial', 'Source', 'School', 'Device_Role', 'Loaner_Station_Number', 'Assigned_Email', 'Hostname', 'Cases']];
for (const d of D) if (d.inRecord && d.status !== 'DEPROVISIONED') assignRows.push([d.serial, 'GAdmin', d.school, d.role, d.assetId || '', d.seedEmail || d.assigned || '', '', d.cases.join(' ')]);
for (const { rec, ...o } of Object.values(pdqBy)) assignRows.push([rec.serialNumber, 'PDQ', o.school, o.role, '', o.assigned || '', o.seedHostname || rec.name, (o.cases || []).join(' ')]);
const none = [
  { serial: newSerial('panel-1', 10), school: 'NPS', role: 'kiosk', who: '', note: 'Promethean ActivPanel 9, NPS room 112' },
  { serial: newSerial('optiplex-office', 7), school: 'NHS', role: 'assigned', who: staffBy.oszafnauer.email, note: 'OptiPlex 3000 in NHS main office, not in PDQ' },
];
for (const n of none) { assignRows.push([n.serial, 'none', n.school, n.role, '', n.who, '', 'no-outside-record']); tag('no-outside-record', { serial: n.serial, role: n.role, name: n.note, assigned: n.who }); }
for (const row of assignRows.slice(1)) if (!row[2]) throw new Error('device without a school: ' + row[0]);

// ---------- checks ----------
const allEmails = new Set(P.flatMap(p => [p.email, ...p.aliases]));
for (const s of serials) if (!s.startsWith('FX')) throw new Error('serial without FX: ' + s);
for (const [serial, rows] of Object.entries(usageTruth)) for (const [, who] of rows) if (who && who !== '@unmanaged' && !allEmails.has(who)) throw new Error(`usage on ${serial} names unknown ${who}`);
for (const row of assignRows.slice(1)) if (row[5] && !allEmails.has(row[5])) throw new Error('assignment names unknown ' + row[5]);
for (const [id, refs] of caseRefs) if (!refs.length) throw new Error('case with no record: ' + id);
if (new Set(gadminDevices.map(d => d.serialNumber)).size !== gadminDevices.length) throw new Error('duplicate GAdmin serial');

// ---------- write ----------
write('gadmin-orgunits.json', jsonLines(orgunits));
write('gadmin-users.json', jsonLines(gadminUsers));
write('gadmin-chromeos-devices.json', jsonLines(gadminDevices));
write('usage-truth.json', jsonMap(usageTruth));
write('pdq-devices.json', jsonLines(pdqDevices));
write('meraki-clients.json', jsonMap(meraki));
write('iiq-users.json', jsonLines(iiqUsers));
write('assignments.csv', assignRows.map(r => r.map(csvCell).join(',')).join('\n') + '\n');

const describe = x => {
  if (x.kind === 'student' || x.kind === 'staff') return `${x.first} ${x.last} \`${x.email}\` (${x.kind === 'student' ? 'grade ' + x.grade : 'staff ' + x.number})`;
  const who = x.assigned ? byEmail.get(x.assigned) : null;
  return `\`${x.serial}\` ${x.name ? '`' + x.name + '` ' : ''}${x.role || ''}${x.assetId ? ' ' + x.assetId : ''}${who ? ` → ${who.first} ${who.last}` : ''}`;
};
const lines = ['# Fixture cases', '', `Generated by \`generate.js\` for ${TODAY}. Do not edit by hand. Every person here is a public F1 figure standing in for a student or staff member.`, '',
  '| Case | What it exercises | Records |', '|---|---|---|'];
for (const [id, refs] of caseRefs) {
  const shown = refs.slice(0, 5).map(describe); if (refs.length > 5) shown.push(`…and ${refs.length - 5} more`);
  lines.push(`| \`${id}\` | ${CASE_TEXT[id].replace(/\|/g, '\\|')} | ${shown.join('<br>').replace(/\|/g, '\\|')} |`);
}
const count = (arr, f) => arr.filter(f).length;
lines.push('', '## Counts', '',
  `- People: ${students.length} students (NES ${count(students, s => s.school === 'NES')}, NPS ${count(students, s => s.school === 'NPS')}, NHS ${count(students, s => s.school === 'NHS')}, OOD ${count(students, s => s.school === 'OOD')}), ${staff.length} staff (${count(staff, s => s.techRole)} techs, ${count(staff, s => s.techRole === 'admin')} admin).`,
  `- GAdmin ChromeOS devices: ${gadminDevices.length} (NES ${count(D, d => d.school === 'NES')}, NPS ${count(D, d => d.school === 'NPS')}, NHS ${count(D, d => d.school === 'NHS')}, OOD ${count(D, d => d.school === 'OOD')}).`,
  `- PDQ Windows devices: ${pdqDevices.length}. Meraki clients: ${Object.keys(meraki).length}. Day-one assignments: ${assignRows.length - 1}.`,
  `- Usage truth: ${Object.values(usageTruth).reduce((n, r) => n + r.length, 0)} device-day rows, ${FIRST_DAY} to ${YESTERDAY}.`, '');
write('CASES.md', lines.join('\n'));
console.log(lines.slice(-6).join('\n'));
