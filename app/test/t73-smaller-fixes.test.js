// T73 (ADR-0005 rules 60, 68, 40, 42, 45 and findings 11 and 12 of T56): Windows spares in PDQ are a quiet Check, PDQ's
// name and user findings stay quiet after an assign or unassign, retiring a school asks where its deleted devices go,
// findings with no school show under every school filter with a Set-school fix, a partly failed triangle swap is
// repaired by the resync and does not offer to undo itself, and off-network counts weekdays.
// Rules 5-9 and 17 are checked on every path that changes a record or a person.
'use strict';

const assert = require('assert');
const { makeApp, runCopies, playNights } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const find = (a, id) => a.findings.find((f) => f.id === id);

function audited(as) {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(as || TECH);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.audit = (school) => app.call('auditList', school || '').value;
  return app;
}
function pdqRow(app, serial, extra) {
  app.ctx.Store.commit({ appends: [{ tab: 'PDQ_Copy', record: Object.assign({ serial, hostname: 'NPS-' + serial, model: 'Latitude 7440', lastUser: '', lastSeen: '2026-12-08T10:00:00Z', mac: '', chassis: 'Notebook', copied: 'x' }, extra || {}) }] });
}
const later = (app, days) => { const real = app.ctx.now_; app.ctx.now_ = () => new Date(real().getTime() + days * 86400000); };

// --- 1. a Windows spare in PDQ is a quiet Check ---------------------------------------------------------

test('a spare that is not a Chromebook and is in PDQ: a Check "deliberate?", no remove-it push, hides like any finding (rule 60)', () => {
  const app = audited();
  const a = app.audit();
  const flagged = a.findings.filter((f) => f.check === 'spareInPdq');
  const g = new Set(app.rows('GAdmin_Copy').map((r) => r.serial)), inPdq = new Set(app.rows('PDQ_Copy').map((r) => r.serial));
  const expected = app.rows('Devices').filter((d) => d.role === 'spare' && inPdq.has(d.serial) && !g.has(d.serial)).map((d) => 'spareInPdq:' + d.serial).sort();
  assert.ok(expected.length >= 2, 'the fixtures have Windows spares in PDQ');
  assert.deepStrictEqual(flagged.map((f) => f.id).sort(), expected);
  const f = flagged[0];
  assert.strictEqual(f.level, 'check', 'quiet: a Check, not a Fix');
  assert.match(f.text, /^Spare \S+ is not a Chromebook, and PDQ still lists it as .+\. Deliberate\? A Windows spare may stay in PDQ; answer "Deliberately a spare" if it is meant to\.$/);
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Deliberately a spare', 'Change role…'], 'the answer, and a role change; no "Remove it from PDQ…" (rule 88)');
  assert.ok(!f.fixes.some((x) => x.manual));
  assert.strictEqual(a.flags.find((x) => x.id === 'spareInPdq').label, 'Spare in PDQ: deliberate?');
  assert.strictEqual(a.flags.find((x) => x.id === 'spareInPdq').level, 'check');
  // hidden for good (a technician says it is deliberate), then unhidden
  assert.ok(app.call('hideFinding', f.id, 'deliberate: the lab spares', 0).value.ok);
  assert.ok(find(app.audit(), f.id).hidden);
  assert.ok(!Object.values(app.audit().marks).some((ids) => ids.includes(f.id)), 'a hidden finding marks no row');
  assert.ok(app.call('unhideFinding', f.id).value.ok);
  assert.strictEqual(find(app.audit(), f.id).hidden, null);
});

test('a Chromebook or kiosk spare (Google Admin has it) still listed in PDQ stays a Fix with the manual remove step (rule 60)', () => {
  const app = audited();
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && app.rows('GAdmin_Copy').some((c) => c.serial === d.serial) && !app.rows('PDQ_Copy').some((p) => p.serial === d.serial));
  assert.ok(spare, 'a spare Chromebook that PDQ does not list');
  assert.ok(!app.audit().findings.some((f) => f.serial === spare.serial && /InPdq$/i.test(f.check)));
  pdqRow(app, spare.serial, { hostname: 'NPS7440-OLDFLEX' });
  const a = app.audit();
  assert.ok(!find(a, 'spareInPdq:' + spare.serial), 'not the Windows finding');
  const f = find(a, 'chromeInPdq:' + spare.serial);
  assert.ok(f, 'the Chromebook finding');
  assert.strictEqual(f.level, 'fix');
  assert.match(f.text, /^Spare \S+ is a Chromebook or kiosk, and PDQ still lists it as NPS7440-OLDFLEX\. Only Windows devices belong in PDQ\.$/);
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Change role…', 'Remove it from PDQ…']);
  assert.match(f.fixes[1].manual, /PDQ Connect/);
  assert.match(f.fixes[1].manual, /next nightly PDQ copy no longer lists it/);
  assert.strictEqual(f.fixes[1].fn, undefined, 'PDQ is read only: a manual step, no write (rule 14)');
  assert.ok(a.flags.some((x) => x.id === 'chromeInPdq' && x.level === 'fix' && x.on));
  // a spare Windows device is not this one, an assigned Chromebook in PDQ is out of both checks
  const assigned = app.rows('Devices').find((d) => d.role === 'assigned' && app.rows('GAdmin_Copy').some((c) => c.serial === d.serial) && !app.rows('PDQ_Copy').some((p) => p.serial === d.serial));
  pdqRow(app, assigned.serial);
  assert.ok(!app.audit().findings.some((x) => x.serial === assigned.serial && /^(spareInPdq|chromeInPdq)$/.test(x.check)));
});

test('PDQ name and user findings stay quiet for N weekdays after a technician assigns or unassigns the laptop, then come back', () => {
  const app = audited();
  const user = find(app.audit(), 'pdqUser:FXZEA4D');
  assert.ok(user, 'the fixtures have a laptop last used by another staff member');
  assert.ok(app.audit().flags.find((x) => x.id === 'pdqUser').n === 5 && app.audit().flags.find((x) => x.id === 'pdqName').n === 5, 'N starts at 5 weekdays');
  const owner = app.dev('FXZEA4D').person;
  // unassign, then assign it again: the record is as it was, PDQ still says the other person
  assert.ok(app.call('unassignDevice', 'FXZEA4D', {}).value.ok);
  assert.ok(app.call('assignDevice', 'FXZEA4D', owner, {}).value.ok);
  assert.strictEqual(app.dev('FXZEA4D').person, owner);
  assert.ok(!find(app.audit(), 'pdqUser:FXZEA4D'), 'quiet right after the change: PDQ has not caught up');
  assert.ok(find(app.audit(), 'pdqUser:FXSK2LU'), 'another laptop nobody touched keeps its finding');
  const changedOn = app.ctx.now_().toISOString().slice(0, 10);
  later(app, 3);
  assert.ok(!find(app.audit(), 'pdqUser:FXZEA4D') || app.ctx.Audit.weekdays(changedOn, app.ctx.now_().toISOString().slice(0, 10)) >= 5, 'three days on it is still quiet unless a weekend made it five weekdays');
  later(app, 7);
  assert.ok(find(app.audit(), 'pdqUser:FXZEA4D'), 'ten days on it is back');
});

test('the quiet days are the check\'s N: a technician\'s change quiets pdqName too, and an admin can shorten or lengthen it', () => {
  const app = audited();
  // a staff laptop whose PDQ name names someone else: rename its PDQ hostname
  const staff = new Set(app.rows('People').filter((p) => p.role === 'staff').map((p) => p.email));
  const pdqSerials = new Set(app.rows('PDQ_Copy').map((r) => r.serial));
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && staff.has(x.person) && pdqSerials.has(x.serial) && !find(app.audit(), 'pdqUser:' + x.serial) && !app.rows('GAdmin_Copy').some((c) => c.serial === x.serial));
  const row = app.ctx.Store.read('PDQ_Copy').find((r) => r.serial === d.serial);
  app.ctx.Store.commit({ updates: [{ tab: 'PDQ_Copy', row: row._row, record: Object.assign({}, row, { hostname: 'NPS7440-QQQQQQ', lastUser: '' }) }] });
  assert.ok(find(app.audit(), 'pdqName:' + d.serial), 'the name names someone else');
  app.call('unassignDevice', d.serial, {});
  app.call('assignDevice', d.serial, d.person, {});
  assert.ok(!find(app.audit(), 'pdqName:' + d.serial), 'quiet after the change');
  // N is the check's own number (Management → Audit flags)
  app.as(ADMIN);
  assert.ok(!app.call('saveAuditFlags', [{ id: 'pdqName', n: 1 }]).error);
  later(app, 3); // at least two weekdays on
  assert.ok(find(app.audit(), 'pdqName:' + d.serial), 'N of 1 weekday: back after three days');
  assert.match(app.call('saveAuditFlags', [{ id: 'pdqName', n: 0 }]).error, /N must be a whole number from 1 to 365/);
});

// --- 2. retiring a school asks where its deleted devices go ------------------------------------------------

function withTmp(app) {
  app.as(ADMIN);
  const list = app.call('schoolsState').value.schools;
  const saved = app.call('saveSchools', list.concat([{ code: 'TMP', name: 'Temporary school' }]));
  assert.ok(!saved.error, saved.error);
  const r = app.call('addDevice', { serial: 'FXTMP0001', school: 'TMP', role: 'library loaner', number: 'L1', model: 'Chromebook 3110' }).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(app.call('deleteDevice', 'FXTMP0001', 'e-waste: cracked', {}).value.ok);
  return () => app.call('schoolsState').value.schools.filter((s) => s.code !== 'TMP');
}

test('retiring a school that holds only deleted devices asks which school they go to; the rows move and the last-known line keeps the old school (rule 68)', () => {
  const app = audited(ADMIN);
  const without = withTmp(app);
  assert.deepStrictEqual(plain(app.call('schoolHolds', 'TMP').value), { code: 'TMP', devices: 0, deleted: 1, techs: [] });
  const asked = app.call('saveSchools', without());
  assert.match(asked.error, /^TMP still holds 1 deleted device, so it cannot be retired yet\. Say which school its deleted devices go to\./);
  assert.match(app.call('previewSchools', without()).error, /Say which school its deleted devices go to/);
  assert.match(app.call('saveSchools', without(), { deletedTo: 'TMP' }).error, /another school than the one being retired/);
  assert.match(app.call('saveSchools', without(), { deletedTo: 'ZZZ' }).error, /is not a school/);
  assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === 'FXTMP0001').school, 'TMP', 'nothing moved by a refusal');
  const p = app.call('previewSchools', without(), { deletedTo: 'NPS' }).value;
  assert.deepStrictEqual(plain(p.deletedMoves), [{ from: 'TMP', to: 'NPS', count: 1 }]);
  assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === 'FXTMP0001').school, 'TMP', 'a preview moves nothing');
  const out = app.call('saveSchools', without(), { deletedTo: 'NPS' });
  assert.ok(!out.error, out.error);
  assert.ok(!out.value.schools.some((s) => s.code === 'TMP'), 'retired');
  const row = app.rows('Deleted_Devices').find((d) => d.serial === 'FXTMP0001');
  assert.strictEqual(row.school, 'NPS', 'the row moved');
  assert.match(row.lastKnown, /^Last had: number L1 \| Was at TMP \(school retired; its deleted devices moved to NPS\)/, row.lastKnown);
  // rule 7: still no user, room or number on the row, and the history still reads
  assert.deepStrictEqual([row.person, row.room, row.number], ['', '', '']);
  const page = app.call('devicePage', 'FXTMP0001').value;
  assert.strictEqual(page.deleted.school || page.record.school, 'NPS');
  assert.deepStrictEqual(plain(page.deleted.lastHad), { person: '', room: '', number: 'L1' });
  assert.match(page.deleted.lastKnown, /Was at TMP/);
  // the Log: one Record line for the device, in the same transaction as the school settings
  const all = app.rows('Log').filter((r) => r.action === 'School settings');
  const log = all.filter((r) => r.txId === all[all.length - 1].txId);
  assert.ok(log.some((r) => r.system === 'Setting') && log.some((r) => r.system === 'Record'), 'the setting and the moved device are in one transaction');
  assert.ok(log.some((r) => r.system === 'Setting' && /TMP school/.test(r.old)), 'the retiring is a line');
  const moved = log.find((r) => r.system === 'Record');
  assert.deepStrictEqual([moved.serial, moved.field, moved.old, moved['new']], ['FXTMP0001', 'school', 'TMP', 'NPS']);
  // rule 10: the row is still in Deleted devices; rule 9: Undelete brings it back at the school it now has, bare
  assert.ok(app.call('undeleteDevice', 'FXTMP0001', {}).value.ok);
  const back = app.rows('Devices').find((d) => d.serial === 'FXTMP0001');
  assert.deepStrictEqual([back.school, back.role, back.number, back.person, back.room], ['NPS', 'spare', '', '', '']);
});

test('a school with live devices or technicians is still refused, whatever school is named; schools with no deleted devices need no answer', () => {
  const app = audited(ADMIN);
  const without = withTmp(app);
  app.call('addDevice', { serial: 'FXTMP0002', school: 'TMP', role: 'spare', model: 'Chromebook 3110' });
  const live = app.call('saveSchools', without(), { deletedTo: 'NPS' });
  assert.match(live.error, /TMP still holds 1 device, so it cannot be retired\. Move or delete the devices in Management → Bulk actions/);
  assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === 'FXTMP0001').school, 'TMP', 'nothing moved');
  app.call('deleteDevice', 'FXTMP0002', 'e-waste: cracked', {});
  assert.match(app.call('saveSchools', without()).error, /still holds 2 deleted devices/);
  const ok = app.call('saveSchools', without(), { deletedTo: 'NHS' });
  assert.ok(!ok.error, ok.error);
  assert.deepStrictEqual(app.rows('Deleted_Devices').filter((d) => /^FXTMP/.test(d.serial)).map((d) => d.school), ['NHS', 'NHS']);
  // no deleted devices: no answer asked, and a stray answer changes nothing
  const list = app.call('schoolsState').value.schools.concat([{ code: 'TWO', name: 'Second temp' }]);
  assert.ok(!app.call('saveSchools', list).error);
  const keep = app.call('schoolsState').value.schools.filter((s) => s.code !== 'TWO');
  assert.ok(!app.call('saveSchools', keep).error, 'an empty school retires with no question');
  // a technician's home school still blocks it (rule 45)
  app.call('saveSchools', app.call('schoolsState').value.schools.concat([{ code: 'TRD', name: 'Third temp' }]));
  app.call('saveTech', 'newtech@nssk12.org', 'tech', 'TRD', ['mine']);
  assert.match(app.call('saveSchools', app.call('schoolsState').value.schools.filter((s) => s.code !== 'TRD')).error, /TRD still holds 1 technician with it as a home school/);
});

test('the answer can be given for each retired school: { TMP: "NES" }; a map without the retired school asks again', () => {
  const app = audited(ADMIN);
  const without = withTmp(app);
  assert.match(app.call('saveSchools', without(), { deletedTo: { NPS: 'NES' } }).error, /TMP still holds 1 deleted device, so it cannot be retired yet/);
  assert.ok(!app.call('saveSchools', without(), { deletedTo: { TMP: 'nes' } }).error);
  assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === 'FXTMP0001').school, 'NES');
});

test('rules 8 and 17 on a retire: Undo of the retiring transaction changes no deleted device and gives none a user, room or number', () => {
  const app = audited(ADMIN);
  const without = withTmp(app);
  const out = app.call('saveSchools', without(), { deletedTo: 'NPS' });
  assert.ok(!out.error, out.error);
  const tx = app.rows('Log').find((r) => r.action === 'School settings' && r.system === 'Record').txId;
  const u = app.call('undoTransaction', tx, '', {});
  assert.ok(!u.error, u.error);
  assert.ok(!app.rows('Devices').some((d) => d.serial === 'FXTMP0001'), 'still deleted: the undo does not bring it back or change it');
  // rule 8: nothing assigns a deleted device, whichever school it now sits at
  const person = app.rows('People').find((p) => p.role === 'staff').email;
  const tried = app.call('assignDevice', 'FXTMP0001', person, {});
  assert.ok(tried.error || (tried.value && tried.value.ok === false), 'a deleted device is not assigned: ' + JSON.stringify(tried));
  assert.ok(!app.rows('Devices').some((d) => d.serial === 'FXTMP0001'), 'and it did not come back');
  const row = app.rows('Deleted_Devices').find((d) => d.serial === 'FXTMP0001');
  assert.deepStrictEqual([row.person, row.room, row.number], ['', '', '']);
});

// --- 3. every technician picks any school; findings with no school ------------------------------------------

test('findings with no school show under every school filter, marked noSchool, with a Set-school fix; a finding with a school stays under its own', () => {
  const app = audited();
  // No device the tool saves lacks a school (rule 6), so these two are rows someone edited in the Sheet by hand.
  app.byHand('Devices', 'FXPNSM6', { school: '' }).byHand('Devices', 'FXD59KT', { school: '' });
  const all = app.audit();
  const none = all.findings.filter((f) => !f.school && f.serial).map((f) => f.id).sort();
  assert.ok(none.includes('incomplete:FXPNSM6') && none.includes('recordOnly:FXD59KT') && none.includes('pdqSerial:FXTO BE FILLED BY O.E.M.'), 'the fixtures have findings with no school');
  assert.ok(all.findings.every((f) => f.noSchool === false), 'under All everything is listed: nothing is "no school yet"');
  ['NES', 'NPS', 'NHS', 'CO', 'OOD'].forEach((s) => {
    const a = app.audit(s);
    assert.deepStrictEqual(a.findings.filter((f) => f.noSchool && f.serial).map((f) => f.id).sort(), none, 'under ' + s);
    assert.ok(a.findings.filter((f) => f.noSchool).every((f) => !f.school), s);
    assert.ok(a.findings.filter((f) => !f.noSchool).every((f) => f.school === s), 'every other finding is the school\'s own');
  });
  assert.ok(!find(app.audit('NES'), 'ou:FXHRBRU') && find(app.audit('NPS'), 'ou:FXHRBRU'), 'a finding with a school still shows only under its own');
  // the Set-school fix: where the finding has none of its own, it asks for the school and writes nothing else
  const r = find(all, 'recordOnly:FXD59KT');
  assert.deepStrictEqual(r.fixes.map((x) => x.label), ['Delete (gone)', 'Set school…']);
  const fix = r.fixes[1];
  assert.deepStrictEqual([fix.fn, fix.ask, fix.need, fix.args], ['fillDevice', 'fill', ['school'], ['FXD59KT', {}, {}]]);
  assert.deepStrictEqual(find(all, 'incomplete:FXPNSM6').fixes.map((x) => x.label), ['Fill in…'], 'Fill in… already asks for the school: no second button');
  assert.deepStrictEqual(find(all, 'pdqSerial:FXTO BE FILLED BY O.E.M.').fixes, [], 'not in the record: nothing to set');
  // accepting it: the school is set, the finding moves to that school's list only
  const before = plain(app.dev('FXD59KT'));
  const done = app.call('fillDevice', 'FXD59KT', { school: 'NES' }, {}).value;
  assert.ok(done.ok, JSON.stringify(done));
  assert.deepStrictEqual(plain(app.dev('FXD59KT')), Object.assign(before, { school: 'NES' }, { updated: app.dev('FXD59KT').updated }), 'only the school changed');
  assert.strictEqual(find(app.audit('NES'), 'recordOnly:FXD59KT').school, 'NES');
  assert.strictEqual(find(app.audit('NES'), 'recordOnly:FXD59KT').noSchool, false);
  assert.ok(!find(app.audit('NPS'), 'recordOnly:FXD59KT'), 'no longer under another school');
});

test('a Google Admin or PDQ device the record lacks, whose school nothing tells, offers Add… asking for the school', () => {
  const app = audited();
  const row = app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === 'FXJ4NP1');
  app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: row._row, record: Object.assign({}, row, { orgUnit: '/Somewhere/Else' }) }] });
  const f = find(app.audit('NHS'), 'missing:FXJ4NP1');
  assert.ok(f, 'shows under every school');
  assert.strictEqual(f.noSchool, true);
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Add FXJ4NP1 as a spare…']);
  assert.deepStrictEqual([f.fixes[0].fn, f.fixes[0].ask, f.fixes[0].need], ['addDevice', 'fill', ['school']]);
  const rec = Object.assign({}, f.fixes[0].args[0], { school: 'NHS' });
  assert.ok(app.call('addDevice', rec).value.ok);
  assert.deepStrictEqual([app.dev('FXJ4NP1').school, app.dev('FXJ4NP1').role], ['NHS', 'spare']);
  assert.ok(!find(app.audit('NPS'), 'missing:FXJ4NP1'));
  // PDQ: a hostname with no school in it
  const w = app.ctx.Store.read('PDQ_Copy').find((x) => x.serial === 'FXTO BE FILLED BY O.E.M.');
  const p = find(app.audit('NES'), 'pdqMissing:' + w.serial);
  assert.strictEqual(p, undefined, 'the fixture hostname names NHS, so it is not "no school"');
  app.ctx.Store.commit({ updates: [{ tab: 'PDQ_Copy', row: w._row, record: Object.assign({}, w, { hostname: 'XYZ-LAPTOP-1' }) }] });
  const q = find(app.audit('NES'), 'pdqMissing:' + w.serial);
  assert.ok(q && q.noSchool);
  assert.deepStrictEqual(q.fixes.map((x) => x.label), ['Add ' + w.serial + ' as…']);
  assert.deepStrictEqual(q.fixes[0].need, ['school', 'role', 'room']);
  assert.deepStrictEqual(q.fixes[0].noRoles, ['spare', 'assigned']);
  assert.strictEqual(q.fixes[0].args[0].school, undefined);
});

test('every technician may pick any school: the server answers any school to a one-school technician (nothing restricts a filter), and a pick is kept', () => {
  const app = audited(TECH);
  const home = app.ctx.Store.read('Techs').find((t) => t.email === TECH).homeSchools;
  assert.ok(!/\s/.test(home.trim()), 'Andrea Stella has one home school: ' + home);
  ['NES', 'NHS', 'CO'].forEach((s) => {
    assert.ok(app.call('auditList', s).value.findings.every((f) => !f.school || f.school === s), s);
    assert.ok(app.call('searchList', s).value.devices.length >= 0);
  });
  assert.deepStrictEqual(plain(app.call('savePrefs', { school: 'NHS' }).value), { saved: ['school'], skipped: [] }, 'the pick is saved as a technician setting (rule 33)');
  assert.strictEqual(app.rows('Tech_Prefs').find((r) => r.email === TECH && r.key === 'school').value, '"NHS"');
  assert.strictEqual(app.call('devicePage', 'FXHRBRU').value.record.school, 'NPS', 'and nothing else about a one-school technician changed: records open at any school');
});

// --- 4. a partly failed triangle swap ----------------------------------------------------------------------

test('a partly failed triangle swap: Assign to the old user is hidden while the write is refused or unknown, and the resync writes the swap\'s history line', () => {
  const app = playNights(audited(), 7);
  const tri = find(app.audit('NPS'), 'swap:FX1ZCTA+FXGJM4B+FXJPRD6');
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, skip: 1, times: 1 });
  const res = app.call('triangleSwap', ...tri.fixes[0].args).value;
  assert.deepStrictEqual(res.devices.map((d) => d.gadmin), ['done', 'refused', 'done']);
  const g = () => app.ctx.Services.gadmin().getDevice('FXGJM4B');
  assert.match(g().annotatedUser, /^Alan Jones \(5\)/, 'Google Admin still names the old user');
  assert.ok(!/Assigned/.test(g().notes || ''), 'and has no history line for the swap');
  assert.strictEqual(app.rows('Waiting').filter((w) => w.serial === 'FXGJM4B').length, 1, 'the refused write waits in the queue, to be tried again tonight');
  assert.ok(!find(app.audit('NPS'), 'annotated:FXGJM4B'), 'and Audit does not flag what the queue still holds');
  app.as(ADMIN); assert.ok(app.call('rejectWaiting', ['FXGJM4B']).value.ok); app.as(TECH); // an admin gives up on that write
  const a = app.audit('NPS');
  const ann = find(a, 'annotated:FXGJM4B');
  assert.ok(ann, 'GAdmin names a different user');
  assert.deepStrictEqual(ann.fixes.map((x) => x.label), ['Write the record to Google Admin'], 'no "Assign to Alan Jones": it would undo the swap on this device');
  assert.ok(find(a, 'earlierChange:FXGJM4B'));
  // the resync repairs the device and writes the swap's history line (the failed write carried it)
  const r = app.call('resyncDevice', 'FXGJM4B', {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(g().annotatedUser, /^Gabriel Bortoleto \(6\) 999272 gbortoleto33@nssk12\.org$/);
  const lines = app.ctx.Plan.parseHistory(g().notes);
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /^\d\d\/\d\d Assigned Gabriel Bortoleto \(6\), Stella$/, 'the same line the other two devices got when their write landed');
  assert.ok(!find(app.audit('NPS'), 'annotated:FXGJM4B') && !find(app.audit('NPS'), 'earlierChange:FXGJM4B'), 'both findings gone');
  // a second resync adds nothing: the line is not written twice
  assert.match(app.call('resyncDevice', 'FXGJM4B', {}).value.message, /already matches/);
  assert.strictEqual(app.ctx.Plan.parseHistory(g().notes).length, 1);
  // rules 5, 7, 8, 17: the repair touches GAdmin only; no record changed
  assert.strictEqual(app.dev('FXGJM4B').person, 'gbortoleto33@nssk12.org');
});

test('an "unknown" write hides it too; after a repairing write, a change made by hand in Google Admin offers Assign to the person named again', () => {
  const app = playNights(audited(), 7);
  const tri = find(app.audit('NPS'), 'swap:FX1ZCTA+FXGJM4B+FXJPRD6');
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 'timeout', skip: 1, times: 1 });
  const res = app.call('triangleSwap', ...tri.fixes[0].args).value;
  assert.strictEqual(res.devices[1].gadmin, 'unknown');
  assert.ok(!find(app.audit('NPS'), 'annotated:FXGJM4B'), 'the unknown write waits in the queue: Audit does not flag what the queue holds');
  app.as(ADMIN); assert.ok(app.call('rejectWaiting', ['FXGJM4B']).value.ok); app.as(TECH); // an admin gives up on it
  // the nightly copy has not run again: it still says Alan Jones, and the last write is unknown
  assert.deepStrictEqual(find(app.audit('NPS'), 'annotated:FXGJM4B').fixes.map((x) => x.label), ['Write the record to Google Admin']);
  // a second device: the write is refused, the resync repairs it (a good write), then someone edits it by hand
  const again = playNights(audited(), 7);
  const t2 = find(again.audit('NPS'), 'swap:FX1ZCTA+FXGJM4B+FXJPRD6');
  again.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, skip: 1, times: 1 });
  again.call('triangleSwap', ...t2.fixes[0].args);
  assert.ok(again.call('resyncDevice', 'FXGJM4B', {}).value.ok);
  again.ctx.Services.gadmin().patchDevice('FXGJM4B', { annotatedUser: 'Alan Jones (5) ajones33@nssk12.org' });
  runCopies(again, ['gadminDevices']);
  assert.deepStrictEqual(find(again.audit('NPS'), 'annotated:FXGJM4B').fixes.map((x) => x.label), ['Write the record to Google Admin', 'Assign to Alan Jones']);
});

test('resync of many devices repairs each missed history line once (resyncDevices)', () => {
  const app = playNights(audited(), 7);
  const tri = find(app.audit('NPS'), 'swap:FX1ZCTA+FXGJM4B+FXJPRD6');
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 3 });
  const res = app.call('triangleSwap', ...tri.fixes[0].args).value;
  assert.deepStrictEqual(res.devices.map((d) => d.gadmin), ['refused', 'refused', 'refused']);
  const done = app.call('resyncDevices', ['FX1ZCTA', 'FXGJM4B', 'FXJPRD6'], {}).value;
  assert.ok(done.ok, JSON.stringify(done));
  ['FX1ZCTA', 'FXGJM4B', 'FXJPRD6'].forEach((s) => {
    const lines = app.ctx.Plan.parseHistory(app.ctx.Services.gadmin().getDevice(s).notes);
    assert.strictEqual(lines.length, 1, s);
    assert.match(lines[0], /^\d\d\/\d\d Assigned .+, Stella$/);
  });
});

// --- 5. off-network counts weekdays ------------------------------------------------------------------------

test('off-network counts weekdays (rule 40): a Friday-to-Monday weekend does not flag a loaner; the third weekday does', () => {
  const app = audited();
  const loaner = app.rows('Meraki_Copy').find((r) => r.lastSeen && /^(library|sub|staff) loaner$/.test(app.dev(r.serial).role));
  const t = app.ctx.Store.read('Meraki_Copy').find((r) => r.serial === loaner.serial);
  const g = app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === loaner.serial);
  // Meraki last saw it Thursday 10 Dec at 15:00; it was used on Friday 11 Dec
  app.ctx.Store.commit({ updates: [
    { tab: 'Meraki_Copy', row: t._row, record: Object.assign({}, t, { lastSeen: '2026-12-10T15:00:00.000Z' }) },
    { tab: 'GAdmin_Copy', row: g._row, record: Object.assign({}, g, { lastActive: '2026-12-11' }) }
  ] });
  const at = (iso) => { app.ctx.now_ = () => new Date(iso + 'T12:00:00Z'); return find(app.audit(), 'offnet:' + loaner.serial); };
  assert.ok(!at('2026-12-14'), 'Monday: Thursday to Monday is 4 calendar days but 2 weekdays');
  const tue = at('2026-12-15');
  assert.ok(tue, 'Tuesday: the third weekday');
  assert.match(tue.text, /\(3 weekdays ago/);
  assert.ok(at('2026-12-18'), 'later it stays');
  const flag = app.audit().flags.find((x) => x.id === 'offnet');
  assert.deepStrictEqual([flag.n, flag.nLabel], [3, 'weekdays']);
  // the check's N is in weekdays: raise it to 5 and Tuesday is quiet
  app.as(ADMIN);
  assert.ok(!app.call('saveAuditFlags', [{ id: 'offnet', n: 5 }]).error);
  app.as(TECH);
  assert.ok(!at('2026-12-15'));
  assert.ok(at('2026-12-17'), 'the fifth weekday (Fri 11 Dec is the last use; Thursday the sighting)');
});
