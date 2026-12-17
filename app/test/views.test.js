// What the page reads: nightly copies, the search list, device and user pages,
// the Meraki lookup, exports, hash lookup and the problem report.
'use strict';

const assert = require('assert');
const { makeApp, fixtures, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';

// Runs every nightly copy to the end, the way the triggers would.
function copied(as) {
  const app = makeApp({ as: as || ADMIN });
  let clock = Date.parse('2026-12-10T02:00:00Z');
  app.ctx.now_ = () => new Date(clock += 50);
  runCopies(app);
  app.as(as || ADMIN);
  return app;
}

test('nightly copies fill GAdmin_Copy, PDQ_Copy and People, and Status says when', () => {
  const app = copied();
  const fx = fixtures.load().fakes;
  assert.strictEqual(app.rows('GAdmin_Copy').length, fx.gadminDevices.length);
  assert.strictEqual(app.rows('PDQ_Copy').length, fx.pdqDevices.length);
  const g = app.rows('GAdmin_Copy').find((r) => r.serial === 'FXVM0SD');
  assert.deepStrictEqual([g.orgUnit, g.wifiMac, g.latestUser], ['/NPS/Students/2034', '02:f1:12:f1:2e:9b', 'aalbon34@nssk12.org']);
  assert.ok(Number(g.activeDays) > 0 && /^2026-1\d-\d\d$/.test(g.lastActive));
  const w = app.rows('PDQ_Copy').find((r) => r.serial === 'FXAQMQL');
  assert.deepStrictEqual([w.hostname, w.lastUser], ['NHS3450-TWOLFF', 'twolff']);
  const p = app.rows('People').find((r) => r.email === 'aalbon34@nssk12.org');
  assert.deepStrictEqual([p.secondId, p.grade, p.gradeSource, p.school, p.schoolSource], ['999850', '5', 'IIQ', 'NPS', 'IIQ']);
  assert.strictEqual(app.rows('People').length, fx.gadminUsers.length);
  const st = app.call('status').value;
  assert.ok(st.copies.every((c) => c.state === 'ok' && !c.stale && c.lastGood), JSON.stringify(st.copies));
  assert.strictEqual(app.rows('Log').length, 0); // copies never write the Log
});

test('a copy that fails says so on Status; the next good run clears it; gone devices are swept', () => {
  const app = copied();
  app.ctx.FakeControl.fail({ system: 'pdq', method: 'listDevices', status: 500, times: 1 });
  app.call('runCopy', 'pdqDevices');
  const trig = () => app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  app.call('jobTick', { triggerUid: trig().getUniqueId() });
  const bad = app.call('status').value.copies.find((c) => c.name === 'pdqDevices');
  assert.strictEqual(bad.state, 'failed');
  assert.match(bad.error, /PDQ 500/);
  assert.ok(bad.lastGood); // the last good copy is still there
  const gone = app.ctx.Schema.toRow('PDQ_Copy', { serial: 'FXGONE01', hostname: 'NPS3450-GONE', copied: 'an old run' });
  app.book.getSheetByName('PDQ_Copy').rows.push(gone);
  app.call('runCopy', 'pdqDevices');
  for (let i = 0; i < 10 && app.ctx.Jobs.running().length; i++) app.call('jobTick', { triggerUid: trig().getUniqueId() });
  assert.strictEqual(app.call('status').value.copies.find((c) => c.name === 'pdqDevices').state, 'ok');
  assert.ok(!app.rows('PDQ_Copy').some((r) => r.serial === 'FXGONE01'));
  assert.strictEqual(app.rows('PDQ_Copy').length, fixtures.load().fakes.pdqDevices.length);
});

test('search list: every device at the school with its user, model and last active', () => {
  const app = copied(TECH);
  const r = app.call('searchList', 'NPS').value;
  assert.ok(r.devices.length > 100 && r.devices.every((d) => d.school === 'NPS'));
  const d = r.devices.find((x) => x.serial === 'FXVM0SD');
  assert.deepStrictEqual([d.name, d.grade, d.kind, d.lastActiveFrom], ['Alexander Albon', '5', 'ChromeOS', 'GAdmin']);
  assert.ok(d.model);
  assert.ok(r.people.length > 400);
  assert.ok(app.call('searchList', '').value.devices.length > r.devices.length);
});

test('device page: record, what GAdmin should hold, the copies, GAdmin now, and the Log', () => {
  const app = copied(TECH);
  app.call('editDevice', 'FXVM0SD', { room: '104' });
  const p = app.call('devicePage', 'fxvm0sd').value;
  assert.strictEqual(p.record.room, '104');
  assert.strictEqual(p.expected.orgUnitPath, '/NPS/Students/2034');
  assert.strictEqual(p.gadminCopy.serial, 'FXVM0SD');
  assert.strictEqual(p.live.system, 'GAdmin');
  assert.ok(p.log.length >= 1 && p.log[0].field);
  assert.strictEqual(p.names[TECH], 'Andrea Stella');
  assert.match(app.call('devicePage', 'FXNOPE00').error, /No device with serial FXNOPE00/);
});

test('user page: devices, the Google account now, and the Log about them', () => {
  const app = copied(TECH);
  const p = app.call('personPage', 'aalbon34@nssk12.org').value;
  assert.strictEqual(p.person.secondId, '999850');
  assert.deepStrictEqual(p.devices.map((d) => d.serial), ['FXVM0SD']);
  assert.strictEqual(p.google.orgUnit, '/NPS/Students/2034');
  assert.strictEqual(p.expectedOu, '/NPS/Students/2034');
  assert.ok(p.latestUserOn.includes('FXVM0SD'));
});

test('network: Meraki by the GAdmin Wi-Fi MAC, with the access point and IP; never stored', () => {
  const app = copied(TECH);
  const n = app.call('network', 'FXVM0SD').value;
  assert.deepStrictEqual([n.seen, n.ap, n.ip], [true, 'NPS-AP-182', '10.20.32.140']);
  assert.match(n.lastSeen, /^20\d\d-/);
  app.ctx.FakeControl.fail({ system: 'meraki', method: '*', status: 429, times: 5 });
  const f = app.call('network', 'FXVM0SD').value;
  assert.strictEqual(f.failed, true);
  assert.strictEqual(f.seen, false);
});

test('Log export: full has names and hashes; AI-safe has hashes only, also inside free text', () => {
  const app = copied(TECH);
  app.call('editDevice', 'FXVM0SD', { notes: 'Alexander Albon dropped it; ask 999850' });
  app.call('unassignDevice', 'FXVM0SD');
  assert.match(app.call('exportLog', 'full').error, /Only admins may export full files/);
  const ai = app.call('exportLog', 'ai').value;
  assert.match(ai.filename, /^gansett-log-ai-safe-\d{4}-\d\d-\d\d\.csv$/);
  const { students, staff } = fixtures.load().identity;
  for (const s of students.concat(staff)) {
    const name = s.First_Name + ' ' + s.Last_Name;
    assert.ok(!ai.csv.includes(name), 'AI-safe export names ' + name);
    assert.ok(!ai.csv.includes(s.Username + '@'), 'AI-safe export has an email');
  }
  assert.ok(!/999850/.test(ai.csv));
  const tok = app.ctx.Views.hash('Alexander Albon');
  assert.ok(ai.csv.includes('[' + tok + '] dropped it'));
  const head = ai.csv.split('\r\n')[0];
  assert.ok(head.includes("User's name hash") && !head.includes("User's name,"));
  const full = app.as(ADMIN).call('exportLog', 'full').value;
  assert.ok(full.csv.includes('Alexander Albon,' + tok));
  assert.ok(full.csv.split('\r\n')[0].includes("Assigned user's email old,Assigned user's email old hash"));
});

test('look up a hash: brackets fine, says what kind of value it was', () => {
  const app = copied(TECH);
  const tok = app.ctx.Views.hash('aalbon34@nssk12.org');
  const r = app.call('lookupHash', '[' + tok.toLowerCase() + ']').value;
  assert.deepStrictEqual([r[0].kind, r[0].name, r[0].secondId], ['email', 'Alexander Albon', '999850']);
  assert.match(app.call('lookupHash', 'nope').error, /8 letters and digits/);
});

test('AI-safe problem report swaps known names and emails for hashes and warns about the rest', () => {
  const app = copied(TECH);
  app.call('unassignDevice', 'FXVM0SD');
  const r = app.call('problemReport', { page: 'search', error: 'Saved, but aalbon34@nssk12.org…', doing: 'unassign', typed: 'Alexander Albon' }).value;
  assert.ok(!/Albon|aalbon34|Stella/.test(r.text), r.text);
  assert.match(r.text, /Technician: \[[A-Z2-9]{8}\]/);
  assert.match(r.warning, /not caught/);
});

test('Management exports: tables full for admins, AI-safe drops the plaintext person columns', () => {
  const app = copied(ADMIN);
  const d = app.call('exportTable', 'Devices', 'ai').value;
  assert.ok(d.csv.split('\r\n')[0].startsWith('Serial,School,Role,Number,Person hash,'));
  assert.ok(!d.csv.includes('@nssk12.org'));
  assert.ok(app.call('exportTable', 'People', 'full').value.csv.includes('aalbon34@nssk12.org'));
  assert.match(app.call('exportTable', 'Secrets', 'full').error, /No such table/);
});

test('network card (T32 default): the newest sighting leads; Meraki first on the same day', () => {
  const { makeApp, runCopies } = require('../local/app');
  const app = runCopies(makeApp({ as: 'sdomenicali@nssk12.org' }));
  const n = app.call('network', 'FXCBUPS').value;
  assert.ok(n.seenBy.length >= 2, JSON.stringify(n.seenBy));
  const days = n.seenBy.map((s) => String(s.when).slice(0, 10));
  assert.deepStrictEqual(days, days.slice().sort().reverse());
  if (days[0] === days[1] && n.seenBy.some((s) => s.source === 'Meraki' && String(s.when).slice(0, 10) === days[0])) assert.strictEqual(n.seenBy[0].source, 'Meraki');
  assert.strictEqual(n.otherSchool, undefined);
});

test('T37: a failed copy emails ALERT_EMAILS once a day, district addresses only; empty sends nothing', () => {
  const app = copied();
  const trig = () => app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  const failOnce = () => {
    app.ctx.FakeControl.fail({ system: 'pdq', method: 'listDevices', status: 500, times: 1 });
    app.call('runCopy', 'pdqDevices');
    app.call('jobTick', { triggerUid: trig().getUniqueId() });
  };
  failOnce();
  assert.strictEqual(app.gas.state.mail.length, 0, 'no setting, no email');
  assert.strictEqual(app.call('status').value.alerts, 0);
  app.ctx.Settings.set('ALERT_EMAILS', 'Admin1@nssk12.org, someone@gmail.com; admin2@nssk12.org');
  assert.strictEqual(app.call('status').value.alerts, 2);
  failOnce();
  assert.strictEqual(app.gas.state.mail.length, 1);
  const m = app.gas.state.mail[0];
  assert.strictEqual(m.to, 'admin1@nssk12.org,admin2@nssk12.org');
  assert.match(m.subject, /PDQ.*copy failed/);
  assert.match(m.body, /PDQ 500/);
  assert.doesNotMatch(m.body, /FX|@/, 'no serials or addresses in the text');
  failOnce();
  assert.strictEqual(app.gas.state.mail.length, 1, 'once a day per copy');
});

test('Exports settings (T14 round 37): who may export full files; a new hash key, logged, old hashes cannot be looked up', () => {
  const app = copied(ADMIN);
  const ex = JSON.parse(JSON.stringify(app.call('status').value.exports));
  const techsOnly = app.rows('Techs').filter((t) => t.role !== 'admin').length;
  assert.deepStrictEqual(ex, { full: 'admins', dflt: 'admins', techsOnly, hashKeyChanged: '' });
  assert.ok(techsOnly > 0, 'the fixtures have technicians who are not admins');
  assert.match(app.call('setExports', 'everyone').error, /admins only or all technicians/);
  assert.match(app.call('setExports').error, /admins only or all technicians/);
  assert.ok(!app.ctx.Settings.get('FULL_EXPORTS'), 'nothing saved');
  assert.strictEqual(app.call('setExports', 'technicians').value.full, 'technicians');
  assert.strictEqual(app.ctx.Settings.get('FULL_EXPORTS'), 'technicians');
  const tok = app.ctx.Views.hash('aalbon34@nssk12.org');
  assert.strictEqual(app.call('lookupHash', tok).value.length, 1);
  const r = app.call('changeHashKey').value;
  assert.match(r.hashKeyChanged, /^\d{4}-\d\d-\d\d$/);
  assert.notStrictEqual(app.ctx.Views.hash('aalbon34@nssk12.org'), tok, 'a new key, new hashes');
  assert.match(app.call('lookupHash', tok).error, /The hash key was changed on \d{4}-\d\d-\d\d, so hashes in files exported before then cannot be looked up/);
  const log = app.rows('Log').filter((x) => x.system === 'Setting');
  assert.deepStrictEqual(log.map((x) => [x.field, x.old, x['new']]), [['full exports', 'admins', 'technicians'], ['hash key', '(old key)', '(new key)']]);
  assert.ok(!JSON.stringify(app.rows('Log')).includes(app.ctx.Settings.get('HASH_KEY')), 'the key never reaches the Log');
});

// Exports to Drive (2026-12-15): the same files, saved in tech-inventory-exports next to the master record.
test('export to Drive: the file lands in tech-inventory-exports, a second one the same day keeps the first, nothing comes back to the page', () => {
  const app = copied(ADMIN);
  const docs = app.gas.state.drive.root.getFoldersByName('Docs').next();
  const a = app.call('exportTable', 'People', 'full', 'drive').value;
  assert.deepStrictEqual(Object.keys(a).sort(), ['filename', 'rows', 'saved'], 'no CSV text returned');
  assert.strictEqual(a.saved.folder, 'tech-inventory-exports');
  assert.match(a.filename, /^gansett-people-full-\d{4}-\d\d-\d\d\.csv$/);
  const b = app.call('exportTable', 'People', 'full', 'drive').value;
  assert.strictEqual(b.filename, a.filename.replace('.csv', '-2.csv'));
  app.call('exportTable', 'Devices', 'ai', 'drive');
  app.call('exportLog', 'ai', 'drive');
  const folder = docs.getFoldersByName('tech-inventory-exports').next();
  const files = []; const it = folder.getFiles(); while (it.hasNext()) files.push(it.next());
  assert.strictEqual(files.length, 4);
  const people = files.find((f) => f.getName() === a.filename);
  assert.ok(people.getBlob().getDataAsString().includes('aalbon34@nssk12.org'), 'full has the email');
  assert.strictEqual(people.getMimeType(), 'text/csv');
  const dev = files.find((f) => /devices-ai-safe/.test(f.getName()));
  assert.ok(!dev.getBlob().getDataAsString().includes('@nssk12.org'), 'AI-safe has none');
  // The same checks as a download: only admins get a full file, anywhere.
  assert.match(app.as('astella@nssk12.org').call('exportLog', 'full', 'drive').error, /Only admins/);
  app.as(ADMIN);
  assert.strictEqual(app.call('exportTable', 'Devices', 'ai').value.csv.split('\r\n')[0].startsWith('Serial,'), true, 'no "to": a download as before');
});

test('device and user pages carry 30 days of Usage, today, and GAdmin\'s recent users', () => {
  const { playNights } = require('../local/app');
  const app = playNights(runCopies(makeApp({ as: ADMIN })), 3);
  const newest = app.rows('Usage').map((u) => String(u.date)).sort().pop();
  app.ctx.now_ = () => new Date(Date.parse(newest) + 86400000 + 43200000); // today is the day after the newest night
  app.as(ADMIN);
  const page = app.call('devicePage', 'FXVM0SD').value;
  assert.match(page.today, /^\d{4}-\d\d-\d\d$/);
  assert.ok(page.usage.length > 0, 'some active days');
  assert.ok(page.usage.every((u, i, a) => u.serial === 'FXVM0SD' && u.date <= page.today && (!i || a[i - 1].date <= u.date) && typeof u.minutes === 'number'));
  assert.ok(Array.isArray(page.live.recentUsers) && page.live.recentUsers.length <= 4);
  const who = page.usage[page.usage.length - 1].user;
  assert.ok(page.names[who], 'the user of the newest day has a name');
  const user = app.call('personPage', who).value;
  const mine = user.use.find((u) => u.serial === 'FXVM0SD');
  assert.ok(mine && mine.days >= 1 && mine.minutes > 0 && mine.last <= user.today && mine.role, JSON.stringify(user.use));
  // deviceUse: every user's days on the devices this user has, for the small dots under each one
  const has = user.devices.map((d) => d.serial);
  assert.ok(user.deviceUse.every((u) => has.includes(u.serial)));
  const owner = app.call('personPage', page.record.person).value;
  assert.ok(owner.deviceUse.some((u) => u.serial === 'FXVM0SD'), 'the owner page carries the device\'s days');
});
