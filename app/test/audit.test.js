// Audit, first slice: findings from the record, the user list and the
// nightly GAdmin copy, checked against the fixture cases (fixtures/CASES.md).
'use strict';

const assert = require('assert');
const { makeApp, runCopies, playNights } = require('../local/app');
const { drainQueue } = require('../local/queue');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';

function audited(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  return app;
}
const find = (list, id) => list.findings.find((f) => f.id === id);

test('fixture cases come out as the findings they were made for', () => {
  const app = audited();
  const a = app.call('auditList', '').value;
  const leaver = find(a, 'leaver:FXEVCMB');
  assert.ok(leaver && leaver.level === 'fix', 'leaver');
  assert.deepStrictEqual(leaver.fixes.map((f) => f.fn), ['unassignDevice', 'deleteDevice']); // T67: collected, or not returned
  const ou = find(a, 'ou:FXHRBRU');
  assert.strictEqual(ou.text, 'FXHRBRU is in the wrong OU for Gaston Mazzacane.');
  assert.match(ou.evidence[0], /the class-year OU is NPS\/Students\/2034\./); // the OU it sits in is the facts line's and the chip's (T64)
  assert.match(find(a, 'annotated:FX1CHTJ').text, /^Google Admin names .+ on FX1CHTJ; the record says /);
  assert.ok(!find(a, 'annotated:FXVM0SD'), 'an enrolling admin in the annotated user counts as unset');
  const spare = find(a, 'spare:FXAEG3D');
  assert.deepStrictEqual([spare.fixes[0].fn, spare.fixes[0].args[0]], ['assignDevice', 'FXAEG3D']);
  assert.match(spare.fixes[0].label, /^Assign to Pascal Wehrlein$/);
  assert.ok(find(a, 'idle:FXN51LR'), 'idle');
  const add = find(a, 'missing:FXJ4NP1').fixes[0].args[0];
  assert.deepStrictEqual([add.serial, add.school, add.role], ['FXJ4NP1', 'NPS', 'spare']);
  assert.ok(!find(a, 'missing:FX3GV4E'), 'a deprovisioned device is not "missing" from the record');
  const levels = a.findings.map((f) => ({ fix: 0, check: 1, info: 2 }[f.level]));
  assert.deepStrictEqual(levels, levels.slice().sort(), 'Fix first, then Check, then Info');
});

test('accepting a fix: Move to the class-year OU writes GAdmin, logs it, and the finding goes', () => {
  const app = audited();
  const r = app.call('resyncDevice', 'FXHRBRU', {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.ctx.Services.gadmin().getDevice('FXHRBRU').orgUnitPath, '/NPS/Students/2034');
  assert.ok(app.rows('Log').some((l) => l.serial === 'FXHRBRU' && l.system === 'GAdmin' && l.action === 'Write record to Google Admin' && l.result === 'done'));
  assert.ok(!find(app.call('auditList', 'NPS').value, 'ou:FXHRBRU'), 'gone at once, not after the next nightly copy');
  assert.strictEqual(app.rows('GAdmin_Copy').find((c) => c.serial === 'FXHRBRU').orgUnit, '/NPS/Students/2034');
  assert.match(app.call('resyncDevice', 'FXHRBRU', {}).value.message, /already matches/);
});

test('a device deprovisioned in GAdmin but still in inventory: the fix deletes it as e-waste', () => {
  const app = audited();
  app.call('addDevice', { serial: 'FX3GV4E', school: 'NPS', role: 'spare' });
  const f = find(app.call('auditList', 'NPS').value, 'deprovisioned:FX3GV4E');
  assert.deepStrictEqual(f.fixes.map((x) => x.fn), ['deleteDevice']);
  assert.strictEqual(app.call('deleteDevice', ...f.fixes[0].args, {}).value.ok, true);
  assert.ok(!find(app.call('auditList', 'NPS').value, 'deprovisioned:FX3GV4E'));
});

test('accepting Unassign for a leaver clears the finding at once (the record changed)', () => {
  const app = audited();
  app.call('unassignDevice', 'FXEVCMB', {});
  assert.ok(!find(app.call('auditList', '').value, 'leaver:FXEVCMB'));
});

test('hide and unhide a finding; both are in the Log', () => {
  const app = audited();
  app.call('hideFinding', 'idle:FXN51LR', 'on medical leave');
  const f = find(app.call('auditList', '').value, 'idle:FXN51LR');
  assert.strictEqual(f.hidden.by, TECH);
  app.call('unhideFinding', 'idle:FXN51LR');
  assert.strictEqual(find(app.call('auditList', '').value, 'idle:FXN51LR').hidden, null);
  assert.deepStrictEqual(app.rows('Log').filter((l) => l.field === 'hidden finding').map((l) => [l.action, l.serial]),
    [['Hide finding', 'FXN51LR'], ['Unhide finding', 'FXN51LR']]);
  assert.match(app.call('hideFinding', 'nonsense').error, /not a finding/);
});

test('Management audit flags: off removes a check for everyone; level and N change what shows', () => {
  const app = audited(ADMIN);
  assert.match(app.as(TECH).call('saveAuditFlags', []).error, /admin/i);
  app.as(ADMIN).call('saveAuditFlags', [{ id: 'idle', on: false }, { id: 'ou', on: true, level: 'info' }, { id: 'spare', on: true, n: 300 }]);
  const a = app.as(TECH).call('auditList', '').value;
  assert.ok(!a.findings.some((f) => f.check === 'idle'));
  assert.strictEqual(find(a, 'ou:FXHRBRU').level, 'info');
  assert.ok(!find(a, 'spare:FXAEG3D'), 'N of 300 active days');
  assert.strictEqual(a.flags.find((f) => f.id === 'spare').n, 300);
});

test('Management audit flags (T14): nonsense is refused whole; a preview counts what moves; one Log line per changed check; defaults', () => {
  const app = audited(ADMIN);
  const idleN = () => app.call('auditList', '').value.flags.find((f) => f.id === 'idle');
  assert.match(app.call('saveAuditFlags', [{ id: 'idle', n: 0 }]).error, /N must be a whole number from 1 to 365/);
  assert.match(app.call('saveAuditFlags', [{ id: 'idle', n: 400 }]).error, /from 1 to 365/);
  assert.match(app.call('saveAuditFlags', [{ id: 'ou', level: 'loud' }, { id: 'idle', on: false }]).error, /Fix, Check or Info/);
  assert.strictEqual(idleN().on, true, 'nothing saved from a refused list');

  const before = app.call('auditList', '').value.findings.filter((f) => f.check === 'idle' && !f.hidden).length;
  assert.ok(before > 0);
  const p = app.call('previewAuditFlags', [{ id: 'idle', on: false }, { id: 'ou', level: 'info' }]).value;
  assert.deepStrictEqual(p.changes.map((c) => c.id).sort(), ['idle', 'ou']);
  const i = idleN();
  assert.strictEqual(p.changes.find((c) => c.id === 'idle').old, 'On, shows as ' + i.level[0].toUpperCase() + i.level.slice(1) + ', N ' + i.n + ' (' + i.nLabel + ')');
  assert.match(p.changes.find((c) => c.id === 'idle')['new'], /^Off, /);
  const moved = p.moved.find((m) => m.id === 'idle');
  assert.deepStrictEqual([moved.before, moved.after], [before, 0]);
  assert.strictEqual(p.total.before - p.total.after, before);
  assert.strictEqual(app.rows('Log').filter((l) => l.action === 'Audit flags').length, 0, 'a preview writes nothing');

  app.call('saveAuditFlags', [{ id: 'idle', on: false }, { id: 'ou', level: 'info' }]);
  const log = app.rows('Log').filter((l) => l.action === 'Audit flags');
  assert.strictEqual(log.length, 2);
  assert.strictEqual(new Set(log.map((l) => l.txId)).size, 1, 'one transaction');
  assert.ok(log.every((l) => l.system === 'Setting' && l.field === 'audit flag'));
  assert.ok(log.some((l) => l['new'] === i.label + ': ' + p.changes.find((c) => c.id === 'idle')['new']), 'the Log line reads as the preview did');
  // Saving the same again writes nothing; checks left out of a list keep their values.
  app.call('saveAuditFlags', [{ id: 'idle', on: false }]);
  assert.strictEqual(app.rows('Log').filter((l) => l.action === 'Audit flags').length, 2);
  assert.strictEqual(app.call('auditList', '').value.flags.find((f) => f.id === 'ou').level, 'info');
  // Only what differs from the defaults is stored; back to default stores nothing.
  assert.deepStrictEqual(JSON.parse(app.gas.state.props.AUDIT_FLAGS), { idle: { on: false }, ou: { level: 'info' } });
  const ou = app.call('auditList', '').value.flags.find((f) => f.id === 'ou');
  app.call('saveAuditFlags', [{ id: 'idle', on: true }, { id: 'ou', level: ou.dflt.level }]);
  assert.deepStrictEqual(JSON.parse(app.gas.state.props.AUDIT_FLAGS), {});
});

test('past auto update: one finding listing every device past its date', () => {
  const app = audited();
  app.ctx.now_ = () => new Date('2031-07-01T12:00:00Z');
  const aue = app.call('auditList', 'NPS').value.findings.filter((f) => f.check === 'aue');
  assert.strictEqual(aue.length, 1);
  assert.ok(aue[0].devices.length > 10, aue[0].text);
  assert.match(aue[0].text, /^\d+ devices are past their auto update date\.$/);
});

test('a school filter keeps that school only, and the findings with no school yet (T73: marked noSchool)', () => {
  const app = audited();
  const a = app.call('auditList', 'NHS').value;
  assert.ok(a.findings.length && a.findings.every((f) => f.school === 'NHS' || (f.noSchool && !f.school)));
  assert.ok(a.findings.some((f) => f.school === 'NHS') && a.findings.some((f) => f.noSchool), 'both kinds are there');
});

test('usage history: one row per device per active day, kept once', () => {
  const app = playNights(audited(), 2);
  const rows = app.rows('Usage');
  const keys = rows.map((r) => r.key);
  assert.strictEqual(new Set(keys).size, keys.length, 'no day twice');
  const swapped = rows.filter((r) => r.serial === 'FXXHMEV');
  assert.ok(swapped.length >= 2, 'FXXHMEV has days');
  assert.ok(swapped.every((r) => /^\d{4}-\d\d-\d\d$/.test(r.date) && Number(r.minutes) >= 30));
});

test('swaps after a week of nights: the clean pair is a swap, the triangle is a triangle swap, a ring of 4 is wrong-device, a one-off sign-in is nothing', () => {
  const app = playNights(audited(), 7);
  const a = app.call('auditList', 'NPS').value;
  const pair = find(a, 'swap:FXNZSUU+FXXHMEV');
  assert.ok(pair, 'clean swap: ' + a.findings.filter((f) => f.check === 'swap' || f.check === 'wrong').map((f) => f.id).join(' '));
  assert.deepStrictEqual(pair.fixes[0].args, ['FXNZSUU', 'FXXHMEV']);
  const wrong = a.findings.filter((f) => f.check === 'wrong');
  const tri = find(a, 'swap:FX1ZCTA+FXGJM4B+FXJPRD6');
  assert.ok(tri, 'triangle: ' + a.findings.filter((f) => f.check === 'swap').map((f) => f.id).join(' '));
  assert.match(tri.text, /^Triangle swap: /);
  assert.strictEqual(tri.fixes[0].fn, 'triangleSwap');
  ['FXJPRD6', 'FXGJM4B', 'FX1ZCTA'].forEach((s) => assert.ok(!wrong.some((w) => w.serial === s), 'no wrong-device for ' + s));
  ['FX58QQB', 'FXG7W0Y', 'FX4FDPL', 'FXXMVP9'].forEach((s) => assert.match(wrong.find((w) => w.serial === s).text, /4-way swap/));
  assert.ok(!a.findings.some((f) => (f.check === 'swap' || f.check === 'wrong') && (f.serial === 'FXAF1KK' || (f.devices || []).includes('FXAF1KK'))), 'one-off sign-in');

  // Accepting it gives each device its apparent user, in one transaction.
  const owners = () => Object.fromEntries(app.rows('Devices').filter((d) => tri.devices.includes(d.serial)).map((d) => [d.serial, d.person]));
  const was = owners();
  const res = app.call('triangleSwap', ...tri.fixes[0].args);
  assert.ok(res.value && res.value.ok, JSON.stringify(res));
  const now = owners();
  assert.deepStrictEqual(Object.values(now).sort(), Object.values(was).sort(), 'same three people');
  tri.fixes[0].args[0].forEach((m) => assert.strictEqual(now[m.serial], m.person));
  tri.devices.forEach((s) => assert.notStrictEqual(now[s], was[s]));
  const logged = app.rows('Log').filter((r) => r.action === 'Triangle swap');
  assert.strictEqual(new Set(logged.map((r) => r.txId)).size, 1, 'one transaction');
  const again = app.call('auditList', 'NPS').value;
  assert.ok(!again.findings.some((f) => f.check === 'swap' && f.devices && f.devices.includes('FXJPRD6')), 'triangle gone');
  // A second click (stale finding) is refused, not applied twice.
  const twice = app.call('triangleSwap', ...tri.fixes[0].args);
  assert.ok(!(twice.value && twice.value.ok), 'stale triangle refused');

  // Accepting the swap fixes it.
  const r = app.call('swapDevices', 'FXNZSUU', 'FXXHMEV');
  assert.ok(r.value.ok, r.value.message);
  assert.ok(!find(app.call('auditList', 'NPS').value, 'swap:FXNZSUU+FXXHMEV'));
  // One wrong-device fix: the device goes to its user, their own becomes a spare.
  const w = wrong.find((x) => x.serial === 'FX58QQB');
  const r2 = app.call(w.fixes[0].fn, ...w.fixes[0].args);
  assert.ok(r2.value.ok, r2.value.message);
  const after = app.call('auditList', 'NPS').value;
  assert.ok(!after.findings.some((f) => f.id === w.id), 'that person is fine now');
});

test('before a few nights of history there are no swap findings', () => {
  const a = audited().call('auditList', 'NPS').value;
  assert.ok(!a.findings.some((f) => f.check === 'swap' || f.check === 'wrong'));
});

test('PDQ: a staff laptop last used by another staff member; a PDQ device not in the record; line 2 facts', () => {
  const app = audited();
  const a = app.call('auditList', '').value;
  const u = find(a, 'pdqUser:FXSK2LU');
  assert.ok(u, 'pdq-other-user case');
  assert.strictEqual(u.fixes[0].fn, 'assignDevice');
  assert.ok(!find(a, 'pdqUser:FXYRDCV'), 'same person, name spelled differently');
  assert.match(find(a, 'ou:FXHRBRU').facts, /^Google Admin: last active \d{4}-\d\d-\d\d, last user .+, OU NPS\/Students\/2033$/);
  app.ctx.Store.commit({ appends: [{ tab: 'PDQ_Copy', record: { serial: '5CDPDQ01', hostname: 'NHS7440-NEWONE', model: 'Latitude 7440', lastUser: '', lastSeen: '2026-12-08T10:00:00Z', mac: '', copied: 'x' } }] });
  const m = find(app.call('auditList', '').value, 'pdqMissing:5CDPDQ01');
  assert.ok(m && m.school === 'NHS', 'school from the name');
  // A Windows device in PDQ is never added as a spare (T46): the tech picks its role, and a room where one is needed.
  assert.deepStrictEqual(m.fixes[0].args[0], { serial: '5CDPDQ01', school: 'NHS', model: 'Latitude 7440' });
  assert.deepStrictEqual([m.fixes[0].ask, m.fixes[0].fn, m.fixes[0].need, m.fixes[0].roomNeeded], ['fill', 'addDevice', ['role', 'room'], false]);
});

test('hide for 30 days: hidden now, back after the date', () => {
  const app = audited();
  assert.ok(app.call('hideFinding', 'idle:FXN51LR', '', 30).value.ok);
  const f = find(app.call('auditList', 'NPS').value, 'idle:FXN51LR');
  assert.ok(f.hidden && /^\d{4}-\d\d-\d\d$/.test(f.hidden.until), JSON.stringify(f.hidden));
  const real = app.ctx.now_;
  app.ctx.now_ = () => new Date(real().getTime() + 31 * 86400000);
  assert.strictEqual(find(app.call('auditList', 'NPS').value, 'idle:FXN51LR').hidden, null);
});

test('Meraki copy of school-day loaners; a loaner used since the network last saw it is flagged', () => {
  const app = audited();
  const copy = app.rows('Meraki_Copy');
  const disabled = (s) => app.rows('GAdmin_Copy').some((c) => c.serial === s && c.status === 'DISABLED');
  assert.ok(copy.length > 5 && copy.every((r) => /loaner/.test(app.rows('Devices').find((d) => d.serial === r.serial).role) || disabled(r.serial)));
  assert.ok(copy.some((r) => app.rows('Devices').find((d) => d.serial === r.serial).school === 'NHS'), 'any loaner can go home (rule 43): high school loaners are copied too');
  const loaner = copy.find((r) => r.lastSeen && /^(library|sub|staff) loaner$/.test(app.rows('Devices').find((d) => d.serial === r.serial).role)); // repair loaners start off (rule 43)
  const g = app.rows('GAdmin_Copy').find((c) => c.serial === loaner.serial);
  const t = app.ctx.Store.read('Meraki_Copy').find((r) => r.serial === loaner.serial);
  const today = app.ctx.now_().toISOString().slice(0, 10);
  app.ctx.Store.commit({ updates: [
    { tab: 'Meraki_Copy', row: t._row, record: Object.assign({}, t, { lastSeen: '2026-11-01T15:00:00.000Z' }) },
    { tab: 'GAdmin_Copy', row: app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === loaner.serial)._row, record: Object.assign({}, g, { lastActive: today }) }
  ] });
  const f = find(app.call('auditList', '').value, 'offnet:' + loaner.serial);
  assert.ok(f, 'off-network finding');
  assert.match(f.text, /last saw it on 2026-11-01 .*It may have gone home\./);
  assert.match(f.facts, /^Meraki: /);
});

test('unused lab station; wrong-device line 2 names the owner; the evidence view', () => {
  const app = audited();
  const lab = app.rows('Devices').find((d) => d.role === 'lab station' && app.rows('GAdmin_Copy').some((c) => c.serial === d.serial));
  const row = app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === lab.serial);
  app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: row._row, record: Object.assign({}, row, { lastActive: '2026-09-01' }) }] });
  assert.match(find(app.call('auditList', '').value, 'unused:' + lab.serial).text, /^lab station .* was last active 2026-09-01, \d+ weekdays ago\.$/);
  playNights(app, 7);
  const w = app.call('auditList', '').value.findings.find((x) => x.check === 'wrong');
  assert.match(w.facts, /^Assigned user .+: (last used \S+ on \d{4}-\d\d-\d\d|no recorded use in 45 days)\.$/);
  const ev = app.call('auditEvidence', [w.serial, 'NOPE123']).value;
  assert.strictEqual(ev.length, 2);
  assert.match(ev[0].gadmin, /; OU .+; active; last sync/);
  assert.ok(ev[0].usage.length > 0 && ev[0].usage[0].who);
  assert.strictEqual(ev[1].record, 'not in the record');
});

test('T16: a laptop name that names someone else, and one for another school', () => {
  const A = makeApp({ seed: false }).ctx.Audit;
  for (const [h, last] of [['NHS7440-GLAMBIA', 'Lambiase'], ['CO-DOMENICALI74', 'Domenicali'], ['NES7440-WHEATLE', 'Wheatley'], ['NHSLAT-ASEIDL', 'Seidl'], ['NHS7440-XMARCOS', 'Marcos Padros'], ['CO-COLLINS3440', 'Collins']]) {
    assert.strictEqual(A.nameMatches(h, last), true, h);
  }
  assert.strictEqual(A.nameMatches('NPS14-STALLARD', 'Adami'), false);
  assert.strictEqual(A.nameMatches('DESKTOP', 'Adami'), null);
  const app = audited();
  let a = app.call('auditList', '').value;
  assert.deepStrictEqual(a.findings.filter((f) => f.check === 'pdqName' || f.check === 'pdqSchool').map((f) => f.id), [], 'the fixtures match');
  const pdq = app.ctx.Store.read('PDQ_Copy');
  const r1 = pdq.find((r) => r.hostname === 'NPS14-ADAMI'), r2 = pdq.find((r) => r.hostname === 'NES14-MEKIES');
  app.ctx.Store.commit({ updates: [
    { tab: 'PDQ_Copy', row: r1._row, record: Object.assign({}, r1, { hostname: 'NPS14-STALLARD' }) },
    { tab: 'PDQ_Copy', row: r2._row, record: Object.assign({}, r2, { hostname: 'NPS14-MEKIES' }) }
  ] });
  a = app.call('auditList', '').value;
  const n = find(a, 'pdqName:' + r1.serial);
  assert.match(n.text, /is assigned to .*Adami.*, but its name says STALLARD\.$/);
  const s = find(a, 'pdqSchool:' + r2.serial);
  assert.match(s.text, /is named for NPS, but the record has it at NES\.$/);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(s.fixes[0].args)), [r2.serial, { school: 'NPS' }, {}]);
  const tx = app.call('editDevice', r2.serial, { school: 'NPS' }, {});
  assert.ok(tx.value && tx.value.ok, JSON.stringify(tx));
});

test('T16/T25 defaults: a spare named for a staff member; a loaner Meraki never saw', () => {
  const app = audited();
  const pdq = app.ctx.Store.read('PDQ_Copy');
  const sp = pdq.find((r) => r.hostname === 'NPS7440-SPARE1');
  app.ctx.Store.commit({ updates: [{ tab: 'PDQ_Copy', row: sp._row, record: Object.assign({}, sp, { hostname: 'NPS7440-VOWLES' }) }] });
  let a = app.call('auditList', '').value;
  const f = find(a, 'pdqName:' + sp.serial);
  assert.match(f.text, /is a spare but is named for .*Vowles.*Rename it on the device, or assign it\.$/);
  assert.ok(!a.findings.some((x) => x.check === 'pdqName' && x.serial !== sp.serial), 'no other name findings');
  const roleOf = (s) => (app.rows('Devices').find((d) => d.serial === s) || {}).role;
  const mk = app.ctx.Store.read('Meraki_Copy').find((r) => /^(library|sub|staff) loaner$/.test(roleOf(r.serial)));
  const g = app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === mk.serial);
  app.ctx.Store.commit({ updates: [
    { tab: 'Meraki_Copy', row: mk._row, record: Object.assign({}, mk, { lastSeen: '' }) },
    { tab: 'GAdmin_Copy', row: g._row, record: Object.assign({}, g, { lastActive: app.ctx.now_().toISOString().slice(0, 10) }) }
  ] });
  a = app.call('auditList', '').value;
  assert.match(find(a, 'macUnknown:' + mk.serial).text, /Meraki has never seen its MAC/);
  assert.ok(!find(a, 'offnet:' + mk.serial));
});

test('T32/T25 defaults on the Network card: sources far apart are called out; an unknown MAC gets a hint', () => {
  const app = audited();
  const g = app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === 'FXQ51X1');
  const n = app.call('network', 'FXQ51X1').value;
  assert.ok(!n.seen && /never seen this device's MAC/.test(n.macHint), JSON.stringify(n));
  const r = app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === 'FXCBUPS');
  app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: r._row, record: Object.assign({}, r, { lastSync: '2026-10-01T10:00:00.000Z' }) }] });
  assert.match(app.call('network', 'FXCBUPS').value.disagree, /^Meraki saw it \d+ days after Google Admin did/);
  assert.ok(g);
});

test('T31: a MAC in the record makes a device Meraki-only; it is copied, shown and flagged when unseen', () => {
  const app = audited();
  const { fixtures } = require('../local/app');
  const mac = Object.keys(fixtures.load().fakes.merakiClients)[0];
  assert.match(app.call('editDevice', 'FX9BK753R2', { mac: 'zz' }, {}).error, /12 hex digits/);
  const e = app.call('editDevice', 'FX9BK753R2', { mac: mac.replace(/:/g, '').toUpperCase() }, {});
  assert.ok(e.value && e.value.ok, JSON.stringify(e));
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'FX9BK753R2').mac, mac);
  const n = app.call('network', 'FX9BK753R2').value;
  assert.ok(n.seen && n.merakiOnly, JSON.stringify(n));
  runCopies(app, ['merakiLoaners']);
  const row = app.ctx.Store.read('Meraki_Copy').find((r) => r.serial === 'FX9BK753R2');
  assert.ok(row && row.lastSeen);
  app.ctx.Store.commit({ updates: [{ tab: 'Meraki_Copy', row: row._row, record: Object.assign({}, row, { lastSeen: '2026-09-01T10:00:00.000Z' }) }] });
  assert.match(find(app.call('auditList', '').value, 'netUnseen:FX9BK753R2').text, /was last seen by Meraki on 2026-09-01, \d+ weekdays ago\.$/);
});

test('T26: OOD_OU blank leaves OOD devices alone; class-year or a fixed OOD path places them', () => {
  const app = audited();
  const C = app.ctx.Core;
  const kid = app.rows('People').find((p) => p.school === 'OOD');
  const dev = { school: 'OOD', role: 'assigned' };
  const person = Object.assign({}, kid, { transition: '' });
  assert.strictEqual(C.ouFor(dev, person, ''), null);
  assert.match(C.ouFor(dev, person, 'class-year'), /^\/OOD\/Students\/20\d\d$/);
  assert.strictEqual(C.ouFor(dev, person, '/OOD'), '/OOD');
  assert.strictEqual(C.ouFor(dev, person, '/NPS/Students'), null, 'only an OOD path');
  app.ctx.Settings.set('OOD_OU', 'class-year');
  assert.match(app.ctx.Plan.gadminTarget(dev, person).orgUnitPath, /^\/OOD\/Students\//);
});

test('No device yet (T13 answer 2): a student signed in on 5+ days with no device; K-2 carts stay quiet', () => {
  const app = playNights(audited(), 7);
  const a = app.call('auditList', '').value;
  const nd = a.findings.filter((f) => f.check === 'nodevice');
  assert.ok(nd.length >= 1 && nd.every((f) => f.school === 'NPS'), JSON.stringify(nd.map((f) => f.id)));
  const f = nd[0];
  assert.match(f.text, /has no assigned device but signed in on \d+ days of the last 45\.$/);
  const pick = f.fixes.find((x) => x.pick);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(pick.args)), ['', f.person]);
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS');
  assert.ok(app.call('assignDevice', spare.serial, f.person, {}).value.ok);
  assert.ok(!find(app.call('auditList', '').value, f.id), 'gone once assigned');
});

test('T16: hyphenated and two-word surnames match on any part; an old or changed name is told apart by PDQ\'s last user', () => {
  const A = makeApp({ seed: false }).ctx.Audit;
  assert.strictEqual(A.nameMatches('NPS14-JONES', 'Smith-Jones'), true);
  assert.strictEqual(A.nameMatches('NPS14-SMITHJO', 'Smith Jones'), true);
  assert.strictEqual(A.nameMatches('NHS7440-KJONES', 'Smith-Jones'), true);
  assert.strictEqual(A.nameMatches('NPS14-BROWN', 'Smith-Jones'), false);
  const app = audited();
  const pdq = app.ctx.Store.read('PDQ_Copy');
  const r = pdq.find((x) => x.hostname === 'NPS14-VOWLES');
  app.ctx.Store.commit({ updates: [{ tab: 'PDQ_Copy', row: r._row, record: Object.assign({}, r, { hostname: 'NPS14-OLDNAME' }) }] });
  const f = find(app.call('auditList', '').value, 'pdqName:' + r.serial);
  assert.match(f.text, /PDQ's last user is them too, but its name says OLDNAME: probably an old or changed name\. Rename it on the device\.$/);
  assert.strictEqual(f.fixes.length, 0);
});

test('T58 rule 42, moved to Management → Schools (T59): usage checks are per school and role; loaners start off, an admin switches a role on for one school', () => {
  const app = audited(ADMIN);
  const st = app.call('schoolsState').value;
  assert.deepStrictEqual(st.usageChecks.map((c) => c.id), ['unused', 'spare', 'offnet']);
  const on = Object.fromEntries(st.schools.map((s) => [s.code, s.usageOn]));
  assert.strictEqual(on.NPS['unused:lab station'], true);
  assert.strictEqual(on.NPS['unused:windows laptop'], true);
  assert.strictEqual(on.NPS['unused:library loaner'], false);
  assert.strictEqual(on.NPS['unused:kiosk'], false);
  assert.strictEqual(on.NHS['offnet:library loaner'], true, 'any loaner can go home, NHS too (rule 43)');
  assert.strictEqual(on.NPS['offnet:repair loaner'], false, 'repair loaners start off');
  assert.strictEqual(on.NPS['spare:spare'], true);
  assert.deepStrictEqual(st.schools.map((s) => s.usageShown), [true, true, true, false, false], 'no grid for Central Office or out-of-district');

  const dev = app.rows('Devices').find((d) => d.role === 'library loaner' && app.rows('GAdmin_Copy').some((c) => c.serial === d.serial));
  const gc = app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === dev.serial);
  app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: gc._row, record: Object.assign({}, gc, { lastActive: '2026-08-01' }) }] });
  assert.ok(!find(app.call('auditList', '').value, 'unused:' + dev.serial), 'off by default');
  const send = (code, grid) => app.call('saveSchools', st.schools.map((s) => (s.code === code ? { code: s.code, usageOn: grid } : { code: s.code })));
  const saved = send(dev.school, { 'unused:library loaner': true });
  assert.ok(!saved.error, saved.error);
  assert.match(find(app.call('auditList', '').value, 'unused:' + dev.serial).text, /was last active 2026-08-01, \d+ weekdays ago\.$/);
  const other = saved.value.schools.find((s) => s.code !== dev.school && s.usageShown);
  assert.strictEqual(other.usageOn['unused:library loaner'], false, 'only that school');
  const logged = app.rows('Log').filter((l) => /^School settings$/.test(l.action) && /Unused/.test(l['new']));
  assert.strictEqual(logged.length, 1);
  assert.strictEqual(logged[0]['new'], dev.school + ' library loaner Unused: on');
  assert.strictEqual(logged[0].old, dev.school + ' library loaner Unused: off');
  // Only the differences from the start values are stored in the school's row.
  const row = () => app.rows('Schools').find((r) => r.code === dev.school);
  assert.strictEqual(row().usage, '{"unused:library loaner":true}');
  // Switching it back to the start value stores nothing.
  send(dev.school, { 'unused:library loaner': false });
  assert.strictEqual(row().usage, '');
  assert.match(send('NPS', { 'unused:bogus': true }).error, /not a usage check/);
});

test('T59: a copy set up with the old AUDIT_USAGE setting keeps its switches until the first save of Management → Schools', () => {
  const app = audited(ADMIN);
  app.ctx.Settings.set('AUDIT_USAGE', JSON.stringify({ NHS: { 'unused:kiosk': true } }));
  app.ctx.Schools.forget();
  const nhs = () => app.call('schoolsState').value.schools.find((s) => s.code === 'NHS');
  assert.strictEqual(nhs().usageOn['unused:kiosk'], true);
  app.call('saveSchools', app.call('schoolsState').value.schools);
  assert.strictEqual(app.rows('Schools').find((r) => r.code === 'NHS').usage, '{"unused:kiosk":true}', 'folded into the Schools tab');
  app.ctx.Settings.set('AUDIT_USAGE', '{}');
  app.ctx.Schools.forget();
  assert.strictEqual(nhs().usageOn['unused:kiosk'], true, 'the tab is read from now on');
});

test('T58 rule 40 and 41: idle counts weekdays (20); no usage check fires in the quiet window, which is two District dates', () => {
  const app = audited(ADMIN);
  const flags = app.call('auditList', '').value.flags;
  const idle = flags.find((x) => x.id === 'idle');
  assert.deepStrictEqual([idle.n, idle.nLabel], [20, 'idle and unused weekdays']); // one N for both checks (D12)
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && x.school === 'NPS' && app.rows('GAdmin_Copy').some((c) => c.serial === x.serial));
  const c = app.ctx.Store.read('GAdmin_Copy').find((r) => r.serial === d.serial);
  app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, { lastActive: '2026-11-02' }) }] });
  app.ctx.now_ = () => new Date('2026-12-10T12:00:00Z'); // 28 calendar days, 28 weekdays after 2 Nov? weekdays only
  const weekdays = app.ctx.Audit.weekdays('2026-11-02', '2026-12-10');
  assert.ok(weekdays >= 20);
  assert.match(find(app.call('auditList', '').value, 'idle:' + d.serial).text, new RegExp('was last active 2026-11-02, ' + weekdays + ' weekdays ago\\.$'));
  app.ctx.now_ = () => new Date('2026-11-20T12:00:00Z'); // 14 weekdays
  assert.ok(!find(app.call('auditList', '').value, 'idle:' + d.serial), 'under 20 weekdays');

  // quiet window: default 20 June to 1 September
  const A = app.ctx.Audit, vals = { quietFrom: '06-20', quietTo: '09-01' };
  assert.deepStrictEqual([A.quiet('2027-06-19', vals), A.quiet('2027-06-20', vals), A.quiet('2027-08-31', vals), A.quiet('2027-09-01', vals)], [false, true, true, false]);
  app.ctx.now_ = () => new Date('2027-07-15T12:00:00Z');
  const quiet = app.call('auditList', '').value.findings.filter((f) => ['idle', 'unused', 'offnet', 'spare', 'nodevice', 'lastLogin', 'netUnseen', 'macUnknown'].includes(f.check));
  assert.strictEqual(quiet.length, 0, 'summer is quiet');
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  assert.ok(!app.call('auditList', '').value.findings.some((f) => f.check === 'idle'), 'a day after the window the summer does not count as idle days (it counts from the window\u2019s end)');
  app.ctx.now_ = () => new Date('2027-10-01T12:00:00Z');
  assert.ok(app.call('auditList', '').value.findings.some((f) => f.check === 'idle'), 'and loud again after 20 weekdays of school');
  // the dates are District settings
  const dist = app.call('districtState').value.fields.filter((f) => /^quiet/.test(f.key));
  assert.deepStrictEqual(dist.map((f) => [f.key, f.value]), [['quietFrom', '06-20'], ['quietTo', '09-01']]);
  assert.match(app.call('saveDistrict', { quietFrom: '31-02' }).error || '', /month and day/);
});

test('T58 rule 44: the exception for a device hides one check on one device for any person; Unhide brings it back', () => {
  const app = audited();
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && x.school === 'NPS' && app.rows('GAdmin_Copy').some((c) => c.serial === x.serial));
  const c = app.ctx.Store.read('GAdmin_Copy').find((r) => r.serial === d.serial);
  app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, { lastActive: '2026-08-01' }) }] });
  assert.ok(!find(app.call('auditList', '').value, 'idle:' + d.serial).hidden);
  assert.ok(app.call('hideForDevice', 'idle', d.serial, '', 0).value.ok, 'a reason is optional');
  const h = find(app.call('auditList', '').value, 'idle:' + d.serial).hidden;
  assert.ok(h && h.forDevice && !h.forPerson, JSON.stringify(h));
  assert.ok(app.rows('Log').some((l) => l.field === 'hidden for a device' && l.serial === d.serial));
  assert.ok(app.call('unhideFinding', h.rule).value.ok);
  assert.ok(!find(app.call('auditList', '').value, 'idle:' + d.serial).hidden);
  assert.match(app.call('hideForDevice', 'bogus', d.serial, '', 0).error, /not an Audit check/);
});

test('ADR-0005 rule 53 (T63): no Audit check and no nightly copy for Meraki clients nobody entered; Meraki is asked only for MACs a technician typed', () => {
  const app = audited();
  assert.ok(!app.ctx.Audit.CHECKS.some((c) => /unclaimed/i.test(c.id)), 'no check for clients nobody claims');
  assert.deepStrictEqual(Array.from(app.ctx.Copies.NAMES), ['gadminDevices', 'pdqDevices', 'people', 'merakiLoaners']);
  assert.strictEqual(app.ctx.Schema.tabs.Meraki_Unclaimed, undefined);
  const a = app.call('auditList', '').value;
  assert.ok(!a.findings.some((f) => /nobody claims|Add as equipment/.test(f.text + JSON.stringify(f.fixes))), 'no finding offers to add a Meraki client as equipment');
});

test('register checks, batch 1: record-only, copy failed, no account, deleted but active, PDQ name, user and serial, unnumbered, two loaners', () => {
  const app = audited();
  let a = app.call('auditList', '').value;
  const ids = a.findings.map((f) => f.id);
  // F1 fixture cases (fixtures/CASES.md)
  const ro = a.findings.filter((f) => f.check === 'recordOnly');
  assert.ok(ro.some((f) => /^FXD59KT/.test(f.serial)), 'the desktop not in PDQ: ' + JSON.stringify(ro.map((f) => f.serial)));
  assert.strictEqual(app.ctx.Audit.untracked({ role: 'kiosk', model: 'Promethean ActivPanel 9' }), true, 'panels are not expected in Google Admin or PDQ');
  assert.ok(!ro.some((f) => /^FXTo Be/.test(f.serial)), 'PDQ upper-cases serials');
  const alias = find(a, 'noAccount:FXBZV88');
  assert.match(alias.text, /mchilton32@nssk12\.org, which is no longer an account; it is probably .* \(mchilton33@nssk12\.org\), whose email changed/);
  assert.deepStrictEqual(alias.fixes[0].args, ['FXBZV88', 'mchilton33@nssk12.org']);
  assert.deepStrictEqual(ro.find((f) => /^FXD59KT/.test(f.serial)).fixes[0].fn, 'deleteDevice');
  assert.ok(ids.includes('pdqFactory:FX8JMV8'), 'DESKTOP-FX4K2LM');
  assert.ok(ids.includes('unnumbered:NHS'), 'NHS library loaners with no number');
  const odd = a.findings.filter((f) => f.check === 'pdqSerial').map((f) => f.text).join(' / ');
  assert.match(odd, /placeholder text from the maker/);
  assert.match(odd, /a virtual machine's ID/);
  assert.ok(!a.findings.some((f) => f.check === 'copyOld'), 'fresh copies: no finding');

  // made-up cases
  const S = app.ctx.Store;
  const dev = (serial) => S.read('Devices').find((d) => d.serial === serial);
  const pdqRow = S.read('PDQ_Copy').find((r) => r.serial === 'FXSK2LU');
  const student = S.read('People').find((p) => p.role === 'student' && p.secondId);
  S.commit({ updates: [{ tab: 'PDQ_Copy', row: pdqRow._row, record: Object.assign({}, pdqRow, { lastUser: String(student.secondId) }) }] });
  const lib = S.read('Devices').find((d) => d.role === 'library loaner');
  const rep = S.read('Devices').find((d) => d.role === 'repair loaner');
  // loaners are not lent in the tool (rule 55): the student is the recent user of both, as Google Admin's copy says
  const today = app.ctx.now_().toISOString().slice(0, 10);
  const gcOf = (serial) => S.read('GAdmin_Copy').find((c) => c.serial === serial);
  S.commit({ updates: [lib, rep].map((d) => ({ tab: 'GAdmin_Copy', row: gcOf(d.serial)._row, record: Object.assign({}, gcOf(d.serial), { latestUser: student.email, lastActive: today }) })) });
  const someone = S.read('Devices').find((d) => d.role === 'assigned' && d.person && d.serial === 'FXN51LR');
  S.commit({ updates: [{ tab: 'Devices', row: someone._row, record: Object.assign({}, someone, { person: 'nobody.here@nssk12.org' }) }] });
  app.ctx.FakeControl.fail({ system: 'pdq', method: 'listDevices', status: 500, times: 3 }); // a server error is tried again twice before the copy fails
  app.as(ADMIN);
  app.call('runCopy', 'pdqDevices');
  const trig = () => app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  for (let i = 0; i < 10 && app.ctx.Jobs.running().length; i++) app.call('jobTick', { triggerUid: trig().getUniqueId() });
  a = app.call('auditList', '').value;
  assert.match(find(a, 'pdqStudent:FXSK2LU').text, /last user was a student, /);
  assert.match(find(a, 'twoLoaners:' + student.email).text, /used two loaners this week/);
  assert.match(find(a, 'noAccount:FXN51LR').text, /nobody\.here@nssk12\.org, which has no Google account/);
  assert.match(find(a, 'copyOld:pdqDevices').text, /copy failed; the last good copy is from /);
  assert.ok(!dev('FX3GV4E') || true);

  // deleted, but Google Admin still ACTIVE: a deprovision that did not take
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'deprovisionDevices', status: 500, times: 1 });
  app.call('deleteDevice', 'FXVM0SD', 'lost', {});
  a = app.call('auditList', '').value;
  assert.ok(!find(a, 'deletedActive:FXVM0SD'), 'while the delete waits in the queue (it is tried again tonight) it is no finding');
  assert.ok(app.call('rejectWaiting', ['FXVM0SD']).value.ok); // an admin gives up on it: the queue no longer holds it
  a = app.call('auditList', '').value;
  assert.match(find(a, 'deletedActive:FXVM0SD').text, /was deleted from the record on .* \(lost\), but Google Admin shows it ACTIVE/);
  assert.strictEqual(app.ctx.Copies.isLocalUser('NHS-CAFE-01\\cafe', 'NHS-CAFE-01'), true);
  assert.strictEqual(app.ctx.Copies.isLocalUser('DISTRICT\\hbird', 'NHS7440-HBIRD'), false);
});

test('register checks, batch 2: earlier change, disabled or lost and online, sign-ins, IIQ gaps, class-year OUs, shared serials, retained', () => {
  const app = audited(ADMIN);
  const S = app.ctx.Store, st = app.ctx.fakeData_();
  const trig = () => app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  let a = app.call('auditList', '').value;
  assert.ok(find(a, 'retained:' + S.read('Devices').find((d) => d.serial === 'FXSKQ44').person), 'Vitantonio Liuzzi');
  assert.ok(!a.findings.some((f) => /^(earlierChange|disabledOnline|lostOnline|summer|dupSerial|noIiq)$/.test(f.check)), JSON.stringify(a.findings.filter((f) => /^(earlierChange|disabledOnline|lostOnline|summer|dupSerial|noIiq)$/.test(f.check)).map((f) => f.id)));

  // a write Google Admin refused, then written again from the finding
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  app.call('unassignDevice', 'FXN51LR', {});
  a = app.call('auditList', '').value;
  assert.ok(!find(a, 'earlierChange:FXN51LR'), 'the refused write waits in the queue to be tried again: Audit does not flag what the queue still holds');
  assert.ok(app.call('rejectWaiting', ['FXN51LR']).value.ok); // an admin gives up on it
  a = app.call('auditList', '').value;
  const ec = find(a, 'earlierChange:FXN51LR');
  assert.match(ec.text, /may not have reached Google Admin: .*annotated user \(refused, /);
  app.call('resyncDevice', 'FXN51LR', {});
  assert.ok(!find(app.call('auditList', '').value, 'earlierChange:FXN51LR'), 'written now');

  // disabled, then reporting to Google again
  const dis = st.get('gadminDevices', 'FXEG1TH');
  dis.lastSync = new Date(app.ctx.now_().getTime() + 3600000).toISOString();
  st.put('gadminDevices', 'FXEG1TH', dis);
  runCopies(app, ['gadminDevices']);
  assert.match(find(app.call('auditList', '').value, 'disabledOnline:FXEG1TH').text, /is disabled in Google Admin, but it reported to Google on /);

  // lost and deleted, then seen by Meraki
  const mac = S.read('GAdmin_Copy').find((r) => r.serial === 'FXCBUPS').wifiMac;
  app.call('deleteDevice', 'FXCBUPS', 'lost: left on the bus', {});
  const key = st.keys('merakiClients').find((k) => st.get('merakiClients', k).mac === mac);
  const cl = st.get('merakiClients', key);
  cl.records[0].lastSeen = Math.floor(app.ctx.now_().getTime() / 1000) + 7200;
  st.put('merakiClients', key, cl);
  runCopies(app, ['merakiLoaners']);
  assert.match(find(app.call('auditList', '').value, 'lostOnline:FXCBUPS').text, /^Lost device FXCBUPS \(deleted .*\) was on the \w+ network on /);

  // sign-ins, IIQ
  const held = S.read('Devices').find((d) => d.serial === 'FXHRBRU');
  const p = S.read('People').find((x) => x.email === held.person);
  S.commit({ updates: [{ tab: 'People', row: p._row, record: Object.assign({}, p, { lastLogin: '2026-10-01T12:00:00.000Z', inIiq: '' }) }] });
  const q = S.read('People').find((x) => x.role === 'student' && x.inIiq === 'yes' && x.email !== p.email);
  S.commit({ updates: [{ tab: 'People', row: q._row, record: Object.assign({}, q, { gradeSource: 'guessed' }) }] });
  a = app.call('auditList', '').value;
  assert.match(find(a, 'lastLogin:' + p.email).text, /has not signed in to Google since 2026-10-01 \(\d+ weekdays\) but still has FXHRBRU/);
  assert.match(find(a, 'noIiq:' + p.email).text, /IIQ has no record for them/);
  assert.match(find(a, 'iiqMissing:' + q.school).facts, /\(grade\)/);
  assert.strictEqual(app.ctx.Audit.weekdays('2026-12-11', '2026-12-15'), 2, 'Fri to Tue: Mon and Tue');

  // a serial read twice in one run
  const twice = app.ctx.Copies.markDupes('PDQ_Copy', [{ serial: 'A1' }, { serial: 'B2' }, { serial: 'A1', hostname: 'second' }], 'stamp-x');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(twice)).map((r) => [r.serial, r.dupes, r.hostname || '']), [['A1', '2', 'second'], ['B2', '', '']]);
  const row = S.read('PDQ_Copy')[0];
  S.commit({ updates: [{ tab: 'PDQ_Copy', row: row._row, record: Object.assign({}, row, { dupes: '2' }) }] });
  assert.match(find(app.call('auditList', '').value, 'dupSerial:pdq:' + row.serial).text, /is on 2 records in PDQ/);

  // The summer checklist (T62) replaces the old incoming-class check: its steps are in rollover.test.js.
  // The fixtures are the school year 2026-27, whose summer is over and clean, so there is no finding.
  assert.deepStrictEqual(app.call('auditList', '').value.findings.filter((f) => f.check === 'summer').map((f) => f.id), []);
});

test('register checks, batch 3: never written (one list), behind, changed by hand, lost with a spare, fit, other school, unclear school', () => {
  const app = audited(ADMIN);
  const S = app.ctx.Store;
  let a = app.call('auditList', '').value;
  const nes = find(a, 'annotate:NES');
  assert.match(nes.text, /^\d+ devices at NES do not have the tool’s annotated user, location and Asset ID/);
  const lost = find(a, 'lost:FXEG1TH');
  assert.deepStrictEqual(lost.fixes.map((f) => f.fn), ['deleteDevice', 'deleteDevice']); // T67: give the spare and delete the lost one, or only delete it
  assert.ok(!find(a, 'spare:FXCDBVT'), 'the lost finding replaces "spare in use"');

  // Write all of NES: the list goes; every device now has a "last written" value
  const r = app.call('resyncDevices', nes.fixes[0].args[0], {}).value;
  assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
  drainQueue(app); // more than 25 devices: the writes wait in the queue until the timed job writes them (T75)
  a = app.call('auditList', '').value;
  assert.ok(!find(a, 'annotate:NES'), 'written');
  assert.match(app.call('resyncDevices', new Array(101).fill(0).map((x, i) => 'S' + i), {}).error, /At most 100/);

  // Behind: the person's name changed after the write
  const d = S.read('Devices').find((x) => x.school === 'NES' && x.role === 'assigned' && x.person);
  const p = S.read('People').find((x) => x.email === d.person);
  S.commit({ updates: [{ tab: 'People', row: p._row, record: Object.assign({}, p, { lastName: p.lastName + '-Smith' }) }] });
  const behind = find(app.call('auditList', '').value, 'behind:' + d.serial);
  assert.match(behind.text, /^Google Admin is behind the record on .*: annotated user ".*" should be ".*-Smith.*"\.$/);
  app.call('resyncDevice', d.serial, {});
  assert.ok(!find(app.call('auditList', '').value, 'behind:' + d.serial), 'written again');

  // Changed by hand: location and Asset ID typed in Google Admin
  const c = S.read('GAdmin_Copy').find((x) => x.serial === d.serial);
  S.commit({ updates: [{ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, { annotatedLocation: 'Library cart', assetId: 'L26' }) }] });
  const hand = find(app.call('auditList', '').value, 'outside:' + d.serial);
  assert.match(hand.text, /location is "Library cart", the tool wrote ".*"; Asset ID is "L26"\./);
  assert.deepStrictEqual(hand.fixes.map((f) => f.label), ['Put it back from the record'], 'an assigned device has no number to take');

  // Notes typed by hand after a write that sent notes
  app.call('unassignDevice', 'FXN51LR', {});
  const n = S.read('GAdmin_Copy').find((x) => x.serial === 'FXN51LR');
  S.commit({ updates: [{ tab: 'GAdmin_Copy', row: n._row, record: Object.assign({}, n, { notes: 'Screen cracked\n\n' + n.notes }) }] });
  const typed = find(app.call('auditList', '').value, 'outside:FXN51LR');
  assert.match(typed.text, /notes is "Screen cracked"/);
  assert.deepStrictEqual(typed.fixes.map((f) => f.fn), ['resyncDevice', 'editDevice']);
  assert.deepStrictEqual(typed.fixes[1].args[1], { notes: 'Screen cracked' });
  app.call('editDevice', 'FXN51LR', { notes: 'Screen cracked' }, {});
  assert.ok(!find(app.call('auditList', '').value, 'outside:FXN51LR'), 'the notes are the record\'s now');

  // Fit and school: a student with a Windows laptop; the OU says another school or grade
  const win = S.read('Devices').find((x) => x.serial === 'FXSK2LU');
  const kid = S.read('People').find((x) => x.role === 'student' && x.school === 'NHS' && x.suspended !== 'yes');
  S.commit({ updates: [{ tab: 'Devices', row: win._row, record: Object.assign({}, win, { person: kid.email }) }] });
  assert.match(find(app.call('auditList', '').value, 'dontFit:FXSK2LU').text, /is a student but holds Windows laptop NHS7440-HBIRD \(FXSK2LU\)/);
  const nps = S.read('Devices').find((x) => x.serial === 'FXHRBRU');
  const kid2 = S.read('People').find((x) => x.email === nps.person);
  S.commit({ updates: [{ tab: 'People', row: kid2._row, record: Object.assign({}, kid2, { orgUnit: '/NHS/Students/2030' }) }] });
  const out = find(app.call('auditList', '').value, 'otherSchool:FXHRBRU');
  assert.match(out.text, /is in the class of 2030, which Google Admin keeps at NHS, but FXHRBRU belongs to NPS in the record\./);
  assert.match(out.facts, /IIQ says NPS; the Google OU wins/);
  assert.deepStrictEqual(out.fixes.map((f) => f.fn), ['editDevice', 'unassignDevice']);
  assert.deepStrictEqual(out.fixes[0].args.slice(0, 2), ['FXHRBRU', { school: 'NHS' }]);
  assert.ok(!find(app.call('auditList', '').value, 'outgrown:FXHRBRU'), 'no grade bands, so no separate outgrown check');
  S.commit({ updates: [{ tab: 'People', row: kid2._row, record: Object.assign({}, kid2, { orgUnit: '/NES/Students/2035' }) }] });
  const other = find(app.call('auditList', '').value, 'otherSchool:FXHRBRU');
  assert.match(other.text, /is in the class of 2035, which Google Admin keeps at NES, but FXHRBRU belongs to NPS in the record/);
  assert.deepStrictEqual(other.fixes[0].args.slice(0, 2), ['FXHRBRU', { school: 'NES' }]);

  // a class year at two schools is the top-level finding (rule 85), not one "unclear school" Check for each device
  const ouRows = S.read('OU_Copy');
  S.commit({ appends: [{ tab: 'OU_Copy', record: { path: '/NPS/Students/2035', copied: ouRows[0].copied } }] });
  const two = app.call('auditList', '').value;
  assert.ok(find(two, 'classYearTwoSchools:2035'), 'the class of 2035 has an OU at NES and NPS');
  assert.ok(!two.findings.some((f) => f.check === 'unclearSchool'), 'no per-device unclear school Check for it');
  assert.ok(!find(two, 'otherSchool:FXHRBRU'));
  // a class with no class-year OU at any school is "unclear": one finding for the class and school with its devices, for a human, never a guess
  S.commit({ updates: [{ tab: 'People', row: kid2._row, record: Object.assign({}, kid2, { orgUnit: '' }) }] });
  S.read('OU_Copy').filter((r) => /\/2034$/.test(r.path)).forEach((r) => S.commit({ updates: [{ tab: 'OU_Copy', row: r._row, record: Object.assign({}, r, { path: r.path.replace(/2034$/, '2099') }) }] }));
  const none = find(app.call('auditList', '').value, 'unclearSchool:2034:NPS');
  assert.match(none.text, /belongs? to students of the class of 2034, which has no class-year OU at any school/);
  assert.ok(none.devices.includes('FXHRBRU'), 'it lists the devices');
  assert.deepStrictEqual(app.call('auditList', '').value.findings.filter((f) => f.check === 'unclearSchool').map((f) => f.id), ['unclearSchool:2034:NPS'], 'one finding for the class, not one for each device');
  // hidden like any finding
  assert.ok(app.call('hideFinding', none.id, 'retained class', 0).value.ok);
  assert.ok(find(app.call('auditList', '').value, none.id).hidden);
});

test('register: IIQ students with no Google account (one list per school)', () => {
  const app = audited(ADMIN);
  const st = app.ctx.fakeData_();
  st.put('iiqUsers', 'newkid40@nssk12.org', { UserId: 'u-new', IsDeleted: false, IsActive: true, FirstName: 'New', LastName: 'Kid', Email: 'newkid40@nssk12.org',
    SchoolIdNumber: '999999', Grade: 'K', LocationName: 'Elementary school', RoleName: 'Student' });
  runCopies(app, ['people']);
  const only = find(app.call('auditList', '').value, 'iiqOnly:NES');
  assert.match(only.text, /^1 active student at NES in IIQ has no Google account/);
  assert.match(only.facts, /New Kid \(newkid40@nssk12\.org, grade K\)/);
});

test('record-only waits 10 weekdays after a device is added (T28 "imported but never enrolled")', () => {
  const app = audited(ADMIN);
  const r = app.call('addDevice', { serial: 'NEWCB001', school: 'NES', role: 'spare', model: 'Chromebook 3110' }).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(!find(app.call('auditList', '').value, 'recordOnly:NEWCB001'), 'waiting for enrollment');
  const real = app.ctx.now_;
  app.ctx.now_ = () => new Date(real().getTime() + 15 * 86400000);
  const f = find(app.call('auditList', '').value, 'recordOnly:NEWCB001');
  app.ctx.now_ = real;
  assert.match(f.text, /^spare NEWCB001 \(Chromebook 3110\) was added on \d{4}-\d\d-\d\d but has not enrolled in Google Admin or checked in to PDQ since/);
  assert.deepStrictEqual(f.fixes[0].args, ['NEWCB001', 'other: never enrolled after it was added']);
});

test('disabled only when nothing replaces it (any unusual status); a hand OU move says so', () => {
  const app = audited(ADMIN);
  let a = app.call('auditList', '').value;
  assert.ok(find(a, 'lost:FXEG1TH'));
  assert.ok(!find(a, 'disabled:FXEG1TH'), 'the spare replaces it');
  const S = app.ctx.Store;
  const d = S.read('Devices').find((x) => x.role === 'assigned' && x.person && x.school === 'NHS' && !find(a, 'disabled:' + x.serial));
  const c = S.read('GAdmin_Copy').find((x) => x.serial === d.serial);
  S.commit({ updates: [{ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, { status: 'RETURN_REQUESTED' }) }] });
  a = app.call('auditList', '').value;
  assert.match(find(a, 'disabled:' + d.serial).text, /^\w+ \(assigned, .+\) is return requested in Google Admin, and nothing replaces it: .+ may have no working device\.$/);

  // FXHRBRU: the tool moves it to its class-year OU; then someone moves it back by hand
  assert.ok(app.call('resyncDevice', 'FXHRBRU', {}).value.ok);
  const g = S.read('GAdmin_Copy').find((x) => x.serial === 'FXHRBRU');
  S.commit({ updates: [{ tab: 'GAdmin_Copy', row: g._row, record: Object.assign({}, g, { orgUnit: '/NPS/Students/2033' }) }] });
  assert.match(find(app.call('auditList', '').value, 'ou:FXHRBRU').evidence.join(' '), / Moved by hand: the tool put it there on \d{4}-\d\d-\d\d\.$/);
});

test('T13 per-person exception: one check hidden for one person on every device, now and later; Unhide removes it', () => {
  const app = audited();
  let a = app.call('auditList', '').value;
  // A check with findings about at least two people.
  const byCheck = {};
  a.findings.filter((f) => f.person && !f.hidden).forEach((f) => { (byCheck[f.check] = byCheck[f.check] || new Set()).add(f.person); });
  const check = Object.keys(byCheck).find((c) => byCheck[c].size >= 2);
  const [p1, p2] = [...byCheck[check]];
  assert.match(app.call('hideForPerson', 'noSuchCheck', p1, 'x').error, /not an Audit check/);
  assert.match(app.call('hideForPerson', check, '', 'x').error, /not about one person/);
  assert.ok(app.call('hideForPerson', check, p1, 'IEP: may keep it', 0).value.ok);
  app.call('hideForPerson', check, p1, 'twice', 0); // a second click adds nothing
  assert.strictEqual(app.rows('Audit_Hidden').filter((h) => h.findingId === 'person:' + check + ':' + p1).length, 1);
  a = app.call('auditList', '').value;
  const mine = a.findings.filter((f) => f.check === check && f.person === p1);
  assert.ok(mine.length && mine.every((f) => f.hidden && f.hidden.forPerson && f.hidden.note === 'IEP: may keep it'));
  assert.ok(a.findings.filter((f) => f.check === check && f.person === p2).every((f) => !f.hidden), 'other people still show');
  assert.ok(a.findings.filter((f) => f.check !== check && f.person === p1).every((f) => !f.hidden || !f.hidden.forPerson), 'other checks still show');
  const log = app.rows('Log').filter((r) => r.field === 'hidden for a person');
  assert.strictEqual(log.length, 1);
  assert.match(log[0]['new'], /: IEP: may keep it$/);
  // Unhide on any of its findings removes the rule.
  app.call('unhideFinding', mine[0].hidden.rule);
  a = app.call('auditList', '').value;
  assert.ok(a.findings.filter((f) => f.check === check && f.person === p1).every((f) => !f.hidden));
  assert.strictEqual(app.rows('Log').filter((r) => r.field === 'hidden for a person').length, 2);
  // Until a date: gone after it.
  app.call('hideForPerson', check, p1, 'this year', 10);
  const before = app.ctx.now_;
  app.ctx.now_ = () => new Date(before().getTime() + 11 * 86400000);
  a = app.call('auditList', '').value;
  assert.ok(a.findings.filter((f) => f.check === check && f.person === p1).every((f) => !f.hidden), 'back after the date');
});
