// The legal rule (CONTEXT.md, ADR-0005 rule 24): no student or staff personal data may reach an AI. An AI-safe file is an
// allow-list (Plan.aiSafeTable): only coded columns whose value fits its code are kept (hashes, serials, schools, roles, models,
// dates, counts); every free-text value (a device note, a room, a device name, a flag or manual-user note, Google Admin's annotated
// text and notes, a delete reason, Last_Known) is only its shape, and a column nobody declared is free text.
//
// This test seeds the fakes with hostile text in every place a technician or Google can put free text, builds EVERY AI-safe output
// (the Log, every Management table, the AI-safe copies saved in Drive, the AI-safe problem report) and scans them for every fake
// person's first name, surname, username, email and number, plus the values the hostile text carries. F1 fixtures only.
'use strict';

const assert = require('assert');
const { makeApp, runCopies, fixtures } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const PHONE = '401-555-0199';
const OUTSIDE = 'jane.parent@example.com';
const MANUAL = { first: 'Jamie', last: 'Placeholder' };
const TABLES = ['Devices', 'Deleted_Devices', 'People', 'Former_People', 'Techs', 'Person_Flags', 'Models'];

function fresh() {
  const app = makeApp({ as: ADMIN });
  runCopies(app);
  app.as(ADMIN);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.people = () => Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  return app;
}
const local = (email) => email.split('@')[0];
// A page call that must succeed: its value, or a failure that says what it was.
const ok = (r, what) => { assert.ok(r.value && r.value.ok !== false && !r.error, what + ': ' + (r.error || JSON.stringify(r.value).slice(0, 300))); return r.value; };
// What a technician might really type about a person: first name, SURNAME in capitals, username, a parent's address and phone number.
const hostile = (p) => 'Lent to ' + p.firstName + ' while ' + p.lastName.toUpperCase() + ' family moves; ask ' + local(p.email) + '; parent ' + OUTSIDE + ' ' + PHONE + '; id ' + p.secondId;

// The same for a short field (a room or a device name has a length limit).
const short = (p) => p.firstName + ' ' + p.lastName.toUpperCase() + ' ' + local(p.email);

// Every fake person's identifying parts, and the hostile values: whole word, case-blind.
function identities() {
  const { students, staff, users } = fixtures.load().identity;
  const names = new Set([MANUAL.first, MANUAL.last, PHONE, OUTSIDE]);
  students.concat(staff).forEach((s) => { names.add(s.First_Name); names.add(s.Last_Name); names.add(s.Student_Number || s.Staff_ID); if (s.Username) names.add(s.Username); });
  users.forEach((u) => { names.add(u.name.givenName); names.add(u.name.familyName); names.add(u.primaryEmail); names.add(local(u.primaryEmail)); });
  return [...names].filter((n) => n && n.length >= 2);
}
const word = (v) => new RegExp('(?<![A-Za-z0-9])' + v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9])', 'i');
const mask = (v) => v.replace(/./g, (c, i) => (i ? '*' : c));
// A hardware model Google Admin or PDQ reports is a product name that may hold a word that is also a fixture's first name ("Mini"):
// those names are taken out of the text first, so only a model the file shows as something else can still be caught.
let reported = null;
function leaks(text, extra, app) {
  // A transaction id is the time and four random hex digits, which are now and then four digits that some made-up staff ID also has.
  text = String(text).replace(/\btx-\d{14}-[0-9a-f]{4}\b/g, 'tx');
  if (app) reported = Object.keys(app.ctx.Views.aiContext().models).sort((a, b) => b.length - a.length);
  const bare = (reported || []).reduce((t, m) => t.split(m).join(''), text);
  return identities().concat(extra || []).filter((v) => word(v).test(bare));
}

// Builds the hostile world and returns what it used.
function seeded(app) {
  const P = app.people();
  const withDevice = (role) => app.rows('Devices').filter((d) => d.person && P[d.person] && P[d.person].role === role && P[d.person].secondId && d.school === 'NPS');
  const [d1, d2, d3] = withDevice('student');
  const s1 = P[d1.person], s2 = P[d2.person], s3 = P[d3.person];
  // A Windows laptop of a staff member who is not a technician: its PDQ user name and hostname carry the person.
  const techs = app.rows('Techs').map((t) => local(t.email));
  const uname = (w) => String(w.lastUser).replace(/^.*\\/, '').toLowerCase();
  const pdq = app.rows('PDQ_Copy').find((w) => w.lastUser && app.dev(w.serial) && app.dev(w.serial).person && !techs.includes(uname(w)));
  assert.ok(pdq, 'a Windows device with a non-technician PDQ user');
  const out = { s1, s2, s3, d1, d2, d3, pdq, extra: [uname(pdq), pdq.hostname.split('.')[0]] };

  app.as(TECH);
  ok(app.call('setDeviceNotes', d1.serial, hostile(s1), {}), 'device note');
  ok(app.call('editDevice', app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'lab station').serial, { room: short(s2) }, {}), 'room'); // a lab station: an assigned device has no room
  ok(app.call('addDevice', { serial: 'FXEQ0001', school: 'NPS', role: 'equipment', room: short(s2), name: short(s1), model: 'Epson ' + s2.lastName }), 'equipment');
  ok(app.call('setFlag', s1.email, 'OOD', hostile(s2)), 'flag note');
  ok(app.call('addManualUser', { name: MANUAL.first + ' ' + MANUAL.last, school: 'NPS', note: hostile(s1) }), 'manual user');
  ok(app.call('markSeen', [d1.serial], hostile(s2)), 'seen note');
  // Google Admin holds free text too: its annotated user, location and notes come back as the Log's old values when the tool writes them.
  const g = app.ctx.Services.gadmin();
  g.patchDevice(d3.serial, { annotatedUser: short(s1) + ' ' + s1.secondId, annotatedLocation: short(s2), notes: hostile(s1) });
  runCopies(app, ['gadminDevices']);
  ok(app.call('setDeviceNotes', d3.serial, 'second note', {}), 'note over Google text');
  ok(app.call('setDeviceNotes', d3.serial, '', {}), 'note cleared');
  // A deleted device keeps what Google and PDQ last said (Last_Known), and the reason's own words.
  ok(app.call('deleteDevice', pdq.serial, 'broken: ' + hostile(s1), { warrantyOk: true }), 'deleted');
  // A student who leaves Google: their number stays in old annotated text in the Log, and Former_People keeps no number.
  const spare = app.rows('Devices').find((x) => x.role === 'spare' && !x.person && x.school === 'NPS' && app.rows('GAdmin_Copy').some((c) => c.serial === x.serial));
  ok(app.call('assignDevice', spare.serial, s3.email, { personalOk: true, otherSchoolOk: true }), 'assigned');
  ok(app.call('unassignDevice', spare.serial, {}), 'unassigned');
  const list = g.listUsers;
  g.listUsers = function (o) { const r = list.call(g, o); r.users = r.users.filter((u) => u.primaryEmail !== s3.email); return r; };
  app.ctx.FakeControl.playDays(1);
  runCopies(app, ['people']);
  g.listUsers = list;
  assert.ok(app.rows('Former_People').some((x) => x.email === s3.email), 'moved to Former_People');
  assert.ok(app.rows('Log').some((r) => String(r.old).includes(s3.secondId)), 'the Log holds their number');
  app.as(ADMIN);
  return out;
}

// Every AI-safe output, by name.
function outputs(app) {
  const out = {};
  app.as(TECH);
  out['Log'] = app.call('exportLog', 'ai').value.csv;
  out['problem report'] = app.call('problemReport', { page: 'looking at ' + app.rows('People')[0].firstName, error: 'No device for ' + app.rows('People')[0].lastName, doing: 'unassign ' + local(app.rows('People')[0].email), typed: app.rows('People')[1].lastName.toLowerCase() + ' ' + PHONE }).value.text;
  const saved = app.call('exportLog', 'ai', 'drive').value;
  out['Log (saved in Drive)'] = fileText(app, saved.filename);
  app.as(ADMIN);
  TABLES.forEach((t) => {
    out[t] = app.call('exportTable', t, 'ai').value.csv;
    out[t + ' (saved in Drive)'] = fileText(app, app.call('exportTable', t, 'ai', 'drive').value.filename);
  });
  return out;
}
function fileText(app, name) {
  const f = Object.values(app.gas.state.drive.files).find((x) => x.name === name);
  assert.ok(f, 'the file ' + name + ' is in Drive');
  return f.getBlob().getDataAsString();
}

test('no AI-safe output holds any fake person\'s name, username, email or number, nor the hostile text typed about them', () => {
  const app = fresh();
  const seed = seeded(app);
  const all = outputs(app);
  const bad = [];
  Object.keys(all).forEach((name) => {
    const hit = leaks(all[name], seed.extra, app);
    if (hit.length) bad.push(name + ': ' + hit.map(mask).join(', '));
  });
  assert.deepStrictEqual(bad, [], 'personal values reached an AI-safe output:\n' + bad.join('\n'));
  Object.keys(all).forEach((name) => assert.ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(all[name]), name + ' holds an email address'));
  assert.strictEqual(Object.keys(all).length, 3 + TABLES.length * 2, 'every output was built: the Log, the report, and each table, downloaded and saved in Drive');
});

test('free text is kept only as its shape: the length and counts of the words, never the words', () => {
  const app = fresh();
  const seed = seeded(app);
  const note = hostile(seed.s1);
  const shape = app.ctx.Plan.aiValue('free', note, {}); // a length band: the exact length and the counts would tell one name from another
  const all = outputs(app);
  assert.ok(all['Devices'].includes(shape), 'a device note is its shape');
  assert.ok(all['Log'].includes(shape), 'and so is the Log\'s device notes column');
  assert.ok(all['Person_Flags'].includes(app.ctx.Plan.aiValue('free', hostile(seed.s2), {})), 'a flag note is its shape');
  assert.ok(all['People'].includes(shape), 'a manual user\'s note is its shape');
  assert.ok(/Typed: <text \d+ chars:/.test(all['problem report']) && /Doing: <text \d+ chars:/.test(all['problem report']) && /Error: <text \d+ chars:/.test(all['problem report']), 'the report says what it was given only by shape');
});

test('a coded column keeps its value, and a value that does not fit its code is only a shape', () => {
  const app = fresh();
  const seed = seeded(app);
  const all = outputs(app);
  const row = (csv, serial) => csv.split('\r\n').find((l) => l.startsWith(serial + ','));
  const head = all['Devices'].split('\r\n')[0].split(',');
  const d1 = row(all['Devices'], seed.d1.serial).split(',');
  assert.strictEqual(d1[head.indexOf('Role')], seed.d1.role);
  assert.strictEqual(d1[head.indexOf('School')], seed.d1.school);
  assert.match(d1[head.indexOf('Person hash')], /^[A-Z2-9]{8}$/);
  // a typed model Google Admin and PDQ never reported is free text; the models they report stay
  assert.ok(all['Models'].indexOf('Epson') < 0, 'a typed equipment model is not kept');
  assert.ok(/^Dell/m.test(all['Models'].split('\r\n').slice(1).join('\n')) || /^[A-Z]/m.test(all['Models'].split('\r\n')[1]), 'reported models stay: ' + all['Models'].split('\r\n')[1]);
  // the delete reason keeps its category only
  assert.match(all['Deleted_Devices'], /,broken,tx-/);
  assert.ok(all['Log'].includes('deleted: broken') && !all['Log'].includes('family moves'));
  // the people files keep grade, school and role as codes
  const ph = all['People'].split('\r\n'), pcol = ph[0].split(',');
  const first = ph[1].split(',');
  assert.match(first[pcol.indexOf('Role')], /^(student|staff)$/);
  assert.match(first[pcol.indexOf('School')], /^[A-Z]{2,3}$/);
  const { Plan } = app.ctx;
  assert.strictEqual(Plan.aiValue('serial', 'FXVM0SD', { idLike: () => false, serials: { FXVM0SD: 1 } }), 'FXVM0SD');
  assert.match(Plan.aiValue('serial', '999850', { idLike: (v) => /^\d{6}$/.test(v) }), /^<text, up to 20 chars>$/, 'a serial the length of a student number is not kept');
  assert.match(Plan.aiValue('date', 'Max Chilton', {}), /^<text, up to 20 chars>$/, 'words in a date column are not kept');
  assert.strictEqual(Plan.aiValue('date', '2026-12-09', {}), '2026-12-09');
});

test('a column nobody declared is free text, so a column added later starts closed', () => {
  const app = fresh();
  const t = app.ctx.Plan.aiSafeTable({ header: ['Serial', 'Brand new column', 'Who hash'], rows: [['FX1', 'Alexander Albon', 'ABCDEFGH']], kinds: ['serial'] }, { idLike: () => false, serials: { FX1: 1 } });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(t)), { header: ['Serial', 'Who hash'], rows: [['FX1', 'ABCDEFGH']] }, 'the plaintext column in front of a hash is dropped');
  const u = app.ctx.Plan.aiSafeTable({ header: ['Serial', 'Brand new column'], rows: [['FX1', 'Alexander Albon']] }, { idLike: () => false });
  assert.match(u.rows[0][0], /^<text, up to 20 chars>$/, 'with no kinds at all, nothing is kept');
  assert.match(u.rows[0][1], /^<text, up to 20 chars>$/, 'a shape is a length band: the exact length and the letters would tell one name from another');
  const v = app.ctx.Plan.aiSafeTable({ header: ['Who', 'Who hash'], rows: [['Alexander Albon', 'not a token']], kinds: ['free', 'hash'] }, {});
  assert.match(v.rows[0][0], /^<text, up to 20 chars>$/, 'a hash column that holds anything but a token is not kept either');
});

test('the AI-safe problem report quotes the page, the tool\'s own fixed messages and an error reference, and shapes the rest', () => {
  const app = fresh();
  app.as(TECH);
  const text = (info) => app.call('problemReport', info).value.text;
  const a = text({ page: 'search/device', error: 'Something went wrong (ref abcdefgh).', doing: 'unassigning', typed: '' });
  assert.ok(a.includes('Page: search/device') && a.includes('Error: Something went wrong (ref abcdefgh).'));
  assert.ok(text({ error: 'Only admins can do that.' }).includes('Error: Only admins can do that.'));
  const b = text({ page: 'Alexander Albon', error: 'No such device for Alexander Albon (ref abcdefgh)', doing: 'x', typed: 'albon' });
  assert.ok(!/Alexander|Albon/i.test(b) && /Page: <text 15 chars/.test(b) && /Error: <text \d+ chars/.test(b));
  assert.ok(/Last 5 Log entries:/.test(b) && /Technician: \[[A-Z2-9]{8}\]/.test(b));
});

test('the Log lines in the problem report keep coded values only', () => {
  const app = fresh();
  const seed = seeded(app);
  app.as(TECH);
  const text = app.call('problemReport', { page: 'log', error: '' }).value.text;
  const lines = text.split('\n').slice(text.split('\n').indexOf('Last 5 Log entries:') + 1);
  assert.ok(lines.length === 5, '5 Log lines: ' + lines.length);
  assert.deepStrictEqual(leaks(text, seed.extra, app), [], 'no personal value in the last five Log entries');
  assert.ok(lines.every((l) => /^  tx?.*\|/.test(l) || /^  \d{4}-\d\d-\d\dT/.test(l)), lines[0]);
});
