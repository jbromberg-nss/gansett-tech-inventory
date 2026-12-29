// T48: a person who leaves the user list keeps their name. The nightly People copy writes a
// Former_People row for anyone it no longer sees (and only after a whole, believable read);
// every place that turns an email into a name looks in People first, then Former_People.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const DAY = 86400000;
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh(as) {
  const app = makeApp({ as: as || ADMIN });
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.night = () => { clock += DAY; };
  app.tick = (ms) => { clock += ms || 60000; };
  app.people = () => Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  app.former = () => app.rows('Former_People');
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}
// A school night's People copy in which Google Admin no longer lists the people in `hide`.
function peopleNight(app, hide) {
  const g = app.ctx.Services.gadmin();
  const real = g.listUsers;
  const hidden = new Set(hide || []);
  g.listUsers = function (o) {
    const r = real.call(g, o);
    r.users = r.users.filter((u) => !hidden.has(String(u.primaryEmail).toLowerCase()));
    return r;
  };
  try { runCopies(app, ['people']); } finally { g.listUsers = real; }
  app.night();
}
// A student with a device assigned to them at NPS.
function owner(app) {
  const p = app.people();
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && p[x.person] && p[x.person].role === 'student');
  return { dev: d, person: p[d.person], name: (p[d.person].firstName + ' ' + p[d.person].lastName).trim() };
}
// Students no device names and no Log row mentions: their names are free to go.
function idle(app, n) {
  const owners = new Set(app.rows('Devices').map((d) => d.person).concat(app.rows('Deleted_Devices').map((d) => d.person)));
  const text = JSON.stringify(app.rows('Log'));
  return app.rows('People').filter((p) => p.role === 'student' && !owners.has(p.email) && text.indexOf(p.email) < 0).slice(0, n);
}
const nameOf = (p) => (p.firstName + ' ' + p.lastName).trim();

// --- the tab -----------------------------------------------------------------------------

test('Former_People is a tab with a name, role, school, grade and the day the person was removed; setup adds it to an existing copy', () => {
  const app = fresh();
  assert.deepStrictEqual(plain(app.ctx.Schema.tabs.Former_People), ['Email', 'First_Name', 'Last_Name', 'Role', 'School', 'Grade', 'Removed', 'Second_ID', 'Google_Id']);
  const book = app.gas.book;
  assert.ok(book.getSheetByName('Former_People'));
  book.sheets = book.sheets.filter((x) => x.name !== 'Former_People'); // a copy set up before T48
  app.gas.state.active = app.gas.state.owner;
  const r = app.call('setupSheet');
  assert.ok(r.value || !r.error, r.error);
  assert.deepStrictEqual(plain(book.getSheetByName('Former_People').rows[0]), plain(app.ctx.Schema.tabs.Former_People));
  assert.deepStrictEqual(app.former(), []);
});

// --- the nightly copy ---------------------------------------------------------------------

test('a person the whole People read no longer lists moves to Former_People, with their name and the day', () => {
  const app = fresh();
  const o = owner(app);
  const before = app.rows('People').length;
  peopleNight(app, []);
  assert.strictEqual(app.rows('People').length, before, 'nobody is missing yet');
  assert.deepStrictEqual(app.former(), []);
  peopleNight(app, [o.person.email]);
  const f = app.former();
  assert.strictEqual(f.length, 1);
  assert.deepStrictEqual([f[0].email, f[0].firstName, f[0].lastName, f[0].role, f[0].school, f[0].grade, f[0].removed],
    [o.person.email, o.person.firstName, o.person.lastName, 'student', o.person.school, o.person.grade, '2026-12-10']);
  assert.strictEqual(app.rows('People').length, before - 1);
  assert.strictEqual(app.people()[o.person.email], undefined, 'no longer in People');
  assert.strictEqual(app.dev(o.dev.serial).person, o.person.email, 'the record still names them');
  // Second_ID and Google_Id are kept only so that a renamed address is recognised as the same person (m4); nothing else reads them
  assert.strictEqual(f[0].secondId, o.person.secondId);
  assert.match(f[0].googleId, /^\d+$/, 'the account\u2019s Google id');
});

test('a failed, an empty or a partial read never turns anyone into a former user', () => {
  const app = fresh();
  const o = owner(app);
  const before = app.rows('People').length;
  const { FakeControl } = app.ctx;
  // failed: Google Admin answers 500 to the user list
  FakeControl.fail({ system: 'gadmin', method: 'listUsers', status: 500, times: 50 });
  runCopies(app, ['people']);
  FakeControl.clearFailures();
  assert.deepStrictEqual([app.former().length, app.rows('People').length], [0, before], 'failed');
  // empty: the call works and lists nobody
  FakeControl.fail({ system: 'gadmin', method: 'listUsers', status: 'empty', times: 50 });
  runCopies(app, ['people']);
  FakeControl.clearFailures();
  assert.deepStrictEqual([app.former().length, app.rows('People').length], [0, before], 'empty');
  // partial: the read stops early and lists only a part of everyone (here, 40% are missing)
  peopleNight(app, Object.keys(app.people()).filter((e, i) => i % 5 < 2));
  assert.deepStrictEqual([app.former().length, app.rows('People').length], [0, before], 'partial');
  const st = app.ctx.Copies.status('people');
  assert.match(st.formerSkipped, /nobody was marked as former/i);
  // the next whole read works as usual, and clears the note
  peopleNight(app, [o.person.email]);
  assert.strictEqual(app.former().length, 1);
  assert.strictEqual(app.ctx.Copies.status('people').formerSkipped, '');
});

test('the first removal date is kept, a returning person is found in People first, and the Former row is never duplicated', () => {
  const app = fresh();
  const o = owner(app);
  const email = o.person.email;
  peopleNight(app, [email]);                       // 2026-12-09: gone
  assert.strictEqual(app.former()[0].removed, '2026-12-09');
  peopleNight(app, []);                            // back
  assert.ok(app.people()[email], 'People has them again');
  assert.strictEqual(app.former().length, 1, 'the Former row is kept');
  app.night(); app.night();
  peopleNight(app, [email]);                       // gone again, later
  assert.strictEqual(app.former().length, 1, 'not duplicated');
  assert.strictEqual(app.former()[0].removed, '2026-12-09', 'the first removal date is kept');
});

// --- one lookup everywhere -----------------------------------------------------------------

test('the device page shows a former owner by name, with "(former)", in the owner, the Log and the history', () => {
  const app = fresh();
  const o = owner(app);
  app.call('setDeviceNotes', o.dev.serial, 'cracked corner');  // a Log row about the device
  peopleNight(app, [o.person.email]);
  const page = app.call('devicePage', o.dev.serial).value;
  const shown = o.name + ' (former)';
  assert.strictEqual(page.names[o.person.email], shown);
  assert.strictEqual(page.record.person, o.person.email, 'the record still names them');
  assert.ok(page.log.some((l) => l.person === o.person.email), 'the Log mentions them');
  assert.strictEqual(page.person, null, 'but the tool does not treat them as a current user');
  // the page's expected Google Admin values are computed without them, as before
  assert.strictEqual(page.expected.annotatedUser, '');
});

test('People wins: a person in both tabs is shown plainly', () => {
  const app = fresh();
  const o = owner(app);
  app.ctx.Store.commit({ appends: [{ tab: 'Former_People', record: { email: o.person.email, firstName: 'Old', lastName: 'Name', role: 'student', school: 'NPS', grade: '5', removed: '2026-01-02' } }] });
  const page = app.call('devicePage', o.dev.serial).value;
  assert.ok(!/former/.test(JSON.stringify(page.names)));
  assert.strictEqual(page.names[o.person.email], o.name);
});

test('Search: a former owner\'s devices and deleted devices carry their name, so the name finds them', () => {
  const app = fresh();
  const o = owner(app);
  const second = app.rows('Devices').find((x) => x.person && x.person !== o.person.email && x.school === 'NPS' && x.role === 'assigned');
  app.call('deleteDevice', second.serial, 'lost');
  // the deleted device was last assigned to the leaver (a deleted device keeps no user of its own: history says, T49)
  const sh = app.gas.book.getSheetByName('Deleted_Devices');
  sh.rows[1][app.ctx.Schema.tabs.Deleted_Devices.indexOf('Last_Known')] = 'Last had: user ' + o.person.email;
  peopleNight(app, [o.person.email]);
  const list = app.call('searchList', '').value;
  const shown = o.name + ' (former)';
  assert.strictEqual(list.devices.find((d) => d.serial === o.dev.serial).name, shown);
  assert.strictEqual(list.deleted.find((d) => d.serial === second.serial).name, shown);
  assert.ok(!list.people.some((p) => p.email === o.person.email), 'the people chips are the current user list');
});

test('Audit rows name a former user, and say they left the user list', () => {
  const app = fresh();
  const o = owner(app);
  runCopies(app);
  app.night();
  peopleNight(app, [o.person.email]);
  const a = app.call('auditList', '').value;
  const f = a.findings.find((x) => x.check === 'noAccount' && x.serial === o.dev.serial);
  assert.ok(f, 'the device assigned to someone no longer in the user list is flagged');
  assert.ok(f.text.indexOf(o.name + ' (former)') >= 0, f.text);
  assert.ok(/no longer in the user list \(since 2026-12-10;/.test(f.text), f.text);
  assert.strictEqual(a.names[o.person.email], o.name + ' (former)');
});

test('the Log tab shows and searches a former user\'s name', () => {
  const app = fresh();
  const o = owner(app);
  app.call('setDeviceNotes', o.dev.serial, 'x');
  app.ctx.Store.commit({ appends: [{ tab: 'Log', record: { txId: 'tx-old', when: '2026-12-01T10:00:00Z', tech: TECH, action: 'Assign', serial: o.dev.serial, person: o.person.email, system: 'Record', field: 'person', old: '', 'new': o.person.email, result: 'done' } }] });
  peopleNight(app, [o.person.email]);
  const r = app.call('logList', 100, o.person.lastName).value;
  assert.ok(r.rows.some((l) => l.txId === 'tx-old'), 'searching the name finds the entry');
  assert.strictEqual(r.names[o.person.email], o.name + ' (former)');
});

test('the history line written to Google Admin names a former owner who is unassigned', () => {
  const app = fresh(TECH);
  const o = owner(app);
  const g = app.ctx.Services.gadmin();
  const had = g.getDevice(o.dev.serial);
  peopleNight(app, [o.person.email]);
  const r = app.call('unassignDevice', o.dev.serial).value;
  assert.strictEqual(r.ok, true, r.message);
  if (had) assert.match(g.getDevice(o.dev.serial).notes, new RegExp('Unassigned ' + o.person.firstName + ' ' + o.person.lastName), 'a name, not an email');
});

// --- exports and hashes ---------------------------------------------------------------------

test('Former users export: names in the full file, hashes only in the AI-safe file; the AI-safe Log and reports scrub their name', () => {
  const app = fresh();
  const o = owner(app);
  peopleNight(app, [o.person.email]);
  const full = app.call('exportTable', 'Former_People', 'full').value;
  assert.ok(full.csv.indexOf(o.person.email) >= 0 && full.csv.indexOf(o.person.lastName) >= 0);
  const head = full.csv.split(/\r?\n/)[0].split(',');
  ['Email', 'Email hash', 'First_Name', 'Last_Name', 'Role', 'School', 'Grade', 'Removed'].forEach((h) => assert.ok(head.includes(h), h));
  assert.ok(!head.some((h) => /(First|Last)_Name hash/.test(h)), 'a person has one hash: no hash of a name part');
  const ai = app.call('exportTable', 'Former_People', 'ai').value;
  assert.ok(ai.csv.indexOf(o.person.email) < 0 && ai.csv.indexOf(o.person.lastName) < 0, 'no email or name in the AI-safe file');
  assert.match(ai.csv, /Email hash/);
  // a former person's name inside free text is scrubbed too
  app.call('setDeviceNotes', o.dev.serial, 'was ' + o.name + "'s");
  const log = app.call('exportLog', 'ai').value;
  assert.ok(log.csv.indexOf(o.person.lastName) < 0, 'the AI-safe Log has no former user\'s name');
  const known = app.ctx.Views.known().filter((k) => k.email === o.person.email);
  assert.ok(known.some((k) => k.kind === 'name') && known.some((k) => k.kind === 'email'));
});

test('a hash of a former user\'s name or email is looked up to them', () => {
  const app = fresh();
  const o = owner(app);
  peopleNight(app, [o.person.email]);
  const token = app.ctx.Views.hash(o.person.email);
  const hit = app.call('lookupHash', '[' + token + ']').value;
  assert.strictEqual(hit[0].email, o.person.email);
  assert.strictEqual(hit[0].name, o.name + ' (former)');
});

test('the full Log export names a former user plainly (a hash must match the known name)', () => {
  const app = fresh();
  const o = owner(app);
  app.call('setDeviceNotes', o.dev.serial, 'x');
  peopleNight(app, [o.person.email]);
  const full = app.call('exportLog', 'full').value;
  assert.ok(full.csv.indexOf(o.name) >= 0);
  assert.ok(full.csv.indexOf('(former)') < 0);
});

// --- retention ------------------------------------------------------------------------------

test('an Archive copy carries Former_People', () => {
  const app = fresh();
  const o = owner(app);
  peopleNight(app, [o.person.email]);
  app.call('saveArchive', { weekly: true, folder: 'Backups' });
  assert.ok(app.call('archiveNow').value.ok);
  const file = Object.values(app.gas.state.drive.files).find((f) => /^Inventory 2026-12-10/.test(f.name));
  const tab = app.gas.books[file.id].tab('Former_People');
  assert.ok(tab && tab.some((r) => r[0] === o.person.email));
});

test('Remove old Log rows drops a Former row only when no Log row, device or deleted device still names the person', () => {
  const app = fresh();
  const fp = (p, removed) => ({ tab: 'Former_People', record: { email: p.email, firstName: p.firstName, lastName: p.lastName, role: p.role, school: p.school, grade: p.grade, removed } });
  const [a, b, c, d] = idle(app, 4);
  // the devices of these four are not theirs for this test
  const logRow = (i, o) => ({ tab: 'Log', record: Object.assign({ txId: 'tx-' + i, when: '2010-01-01T00:00:00.000Z', tech: TECH, action: 'Assign', serial: 'S' + i, person: '', system: 'Record', field: 'room', old: '', 'new': '', result: 'done' }, o) });
  app.ctx.Store.commit({ appends: [
    fp(a, '2011-01-01'), fp(b, '2011-01-01'), fp(c, '2011-01-01'), fp(d, '2011-01-01'),
    logRow(1, { person: a.email, field: 'person', 'new': a.email }),                       // old row only: a goes
    logRow(2, { when: '2026-12-01T00:00:00.000Z', person: b.email, field: 'person', old: b.email }), // a recent row names b: b stays
    logRow(3, { when: '2026-12-01T00:00:00.000Z', field: 'inventory', old: 'deleted 2026-11-01T00:00:00.000Z by ' + TECH + '; reason: lost; last known: Google Admin: last user ' + c.email, 'new': 'in' }) // inside free text: c stays
  ] });
  const dev = app.rows('Devices').find((x) => x.role === 'spare');
  app.ctx.Store.commit({ updates: [{ tab: 'Devices', row: app.ctx.Store.read('Devices').find((x) => x.serial === dev.serial)._row, record: Object.assign({}, dev, { person: d.email }) }] }); // a device names d: d stays
  const r = app.call('runLogTrim', 10).value;
  assert.strictEqual(r.ok, true);
  const left = app.former().map((x) => x.email).sort();
  assert.deepStrictEqual(left, [b.email, c.email, d.email].sort(), 'only a, named by nothing that remains, was removed');
  assert.match(r.message, /1 former user/);
});

test('a trim preview says how many former users would go with it', () => {
  const app = fresh();
  const p = idle(app, 1)[0];
  app.ctx.Store.commit({ appends: [
    { tab: 'Former_People', record: { email: p.email, firstName: p.firstName, lastName: p.lastName, role: 'student', school: 'NPS', grade: '5', removed: '2011-01-01' } },
    { tab: 'Log', record: { txId: 'tx-9', when: '2010-01-01T00:00:00.000Z', tech: TECH, action: 'Assign', serial: 'S9', person: p.email, system: 'Record', field: 'person', old: '', 'new': p.email, result: 'done' } }
  ] });
  const pv = app.call('previewLogTrim', 10).value;
  assert.strictEqual(pv.former, 1);
});
