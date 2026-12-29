// Review round 3, year parts m3 and m4. One person can sit under two keys: a person added by hand (manual-0001) who later gets a Google account
// with the same student number, and a student whose Google address was renamed (the old address leaves the user list, a new one arrives). The
// devices, flags and hidden exceptions stay on the old key. Audit now says so and offers one fix, "Join people", that moves all of it to the
// account in one transaction with an Undo. Nothing is ever joined by itself.
'use strict';

const assert = require('assert');
const { world } = require('./year-world');

function manualWithDevice() {
  const app = world();
  app.nightly('2026-12-10'); app.at('2026-12-10', 10);
  const key = app.fresh('addManualUser', { name: 'Nico Rosberg', studentId: '999777', school: 'NPS' }).value.key;
  const dv = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS' && app.gdev(d.serial));
  assert.ok(!app.fresh('assignDevice', dv.serial, key, {}).error);
  assert.ok(app.fresh('setFlag', key, 'OOD', 'placed at a day school').value.ok);
  assert.ok(app.fresh('hideForPerson', 'idle', key, 'by hand', 0).value.ok);
  app.coll('gadminUsers').put('nrosberg33@nssk12.org', { id: '555000111', primaryEmail: 'nrosberg33@nssk12.org', name: { givenName: 'Nico', familyName: 'Rosberg' }, orgUnitPath: '/NPS/Students/2033', externalIds: [{ value: '999777' }] });
  app.coll('iiqUsers').put('nrosberg33@nssk12.org', { Email: 'nrosberg33@nssk12.org', FirstName: 'Nico', LastName: 'Rosberg', Grade: '6', LocationName: 'Middle school', SchoolIdNumber: '999777', RoleName: 'Student', IsActive: true });
  ['2026-12-11', '2026-12-12'].forEach((d) => app.nightly(d));
  app.at('2026-12-12', 10);
  return { app, key, serial: dv.serial, to: 'nrosberg33@nssk12.org' };
}
const flagsOf = (app, keys) => app.rows('Person_Flags').filter((x) => x.flag === 'OOD' && keys.includes(x.person)).map((x) => x.person); // the first People copy also seeds OOD flags from IIQ
const finding = (app, check, id) => app.audit().findings.find((f) => f.check === check && (!id || f.id === id));

test('a manual person whose number now matches a Google account gets a finding, and nothing moves until a technician joins them', () => {
  const { app, key, serial, to } = manualWithDevice();
  const f = finding(app, 'sameAsManual', 'sameAsManual:' + key);
  assert.ok(f, 'a finding names the pair');
  assert.match(f.text, /same student number/);
  assert.match(f.text, /1 device, 1 flag, 1 hidden exception/);
  assert.strictEqual(f.fixes.length, 1);
  assert.deepStrictEqual([f.fixes[0].fn, f.fixes[0].args], ['joinPeople', [key, to]]);
  assert.strictEqual(app.dev(serial).person, key, 'nightly copies and the Audit joined nothing by themselves');
});

test('joining moves the devices, flags, hidden exceptions and history in one transaction, and the Undo puts every part back', () => {
  const { app, key, serial, to } = manualWithDevice();
  const r = app.fresh('joinPeople', key, to);
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.strictEqual(app.dev(serial).person, to);
  assert.match(app.gdev(serial).annotatedUser, /Nico Rosberg \(6\) 999777 nrosberg33@/, 'Google Admin\u2019s annotated user follows, as for any assign');
  assert.deepStrictEqual(flagsOf(app, [key, to]), [to]);
  assert.ok(app.rows('Audit_Hidden').some((h) => h.findingId === 'person:idle:' + to) && !app.rows('Audit_Hidden').some((h) => h.findingId === 'person:idle:' + key));
  const tx = app.rows('Log').filter((l) => l.txId === r.value.txId);
  assert.ok(tx.every((l) => l.action === 'Join people'), 'one transaction');
  assert.ok(tx.some((l) => l.field === 'joined from' && l.old === key && l.person === to));
  // the person page reads the old key's history with the account's own
  const page = app.fresh('personPage', to).value;
  assert.ok(page.log.some((l) => l.person === key), 'the manual key’s history shows on the account’s page');
  assert.ok(page.flags.items.some((x) => x.flag === 'OOD'));
  // nothing left to join: the finding offers only the manual row's removal
  const after = finding(app, 'sameAsManual', 'sameAsManual:' + key);
  assert.ok(after && after.fixes.length === 1 && after.fixes[0].fn === 'removeManualUser' && /Nothing is left/.test(after.text));

  const pre = app.fresh('undoPreview', r.value.txId, '').value;
  assert.ok(pre.records.some((x) => /OOD flag: back on/.test(x.text)), JSON.stringify(pre.records));
  const u = app.fresh('undoTransaction', r.value.txId, '', {});
  assert.ok(u.value && u.value.ok, JSON.stringify(u));
  assert.strictEqual(app.dev(serial).person, key);
  assert.match(app.gdev(serial).annotatedUser, /Nico Rosberg \(manual\)/, 'and follows the record back');
  assert.deepStrictEqual(flagsOf(app, [key, to]), [key]);
  assert.ok(app.rows('Audit_Hidden').some((h) => h.findingId === 'person:idle:' + key));
});

test('a join is refused for a suspended account, for another manual user, and for a person who still has an account of their own', () => {
  const { app, key, to } = manualWithDevice();
  app.user(to, (u) => { u.suspended = true; });
  app.nightly('2026-12-13');
  assert.match(app.fresh('joinPeople', key, to).value.message, /suspended/);
  assert.match(app.fresh('joinPeople', key, 'manual-0009').value.message, /not a Google account/);
  const other = app.rows('People').find((p) => /33@/.test(p.email) && p.email !== to && p.suspended !== 'yes').email;
  assert.match(app.fresh('joinPeople', to, other).value.message, /still a Google account of its own|nothing is given/);
});

function renamed() {
  const app = world();
  app.nightly('2026-12-10');
  const dev = app.rows('Devices').find((d) => d.role === 'assigned' && /33@nssk12.org$/.test(d.person) && app.gdev(d.serial));
  const e = dev.person, n = e.replace('33@', 'smith33@');
  app.at('2026-12-10', 10);
  app.fresh('setFlag', e, 'OOD', 'placed at a day school');
  app.fresh('hideForPerson', 'idle', e, 'by hand', 0);
  return { app, dev, e, n };
}
const rename = (app, e, n, change) => {
  const c = app.coll('gadminUsers'), u = c.get(e);
  u.primaryEmail = n; change(u); c.del(e); c.put(n, u);
  const i = app.coll('iiqUsers'), k = i.all().find((x) => String(x.Email).toLowerCase() === e);
  if (k) { k.Email = n; i.del(e); i.put(n, k); }
  app.nightly('2026-12-11');
};

test('a renamed Google address (same Google id) is one finding with a join, not a leaver and a newcomer', () => {
  const { app, dev, e, n } = renamed();
  rename(app, e, n, (u) => { u.name.familyName = 'Chilton-Smith'; u.aliases = [e]; });
  const all = app.audit().findings;
  const f = all.find((x) => x.check === 'renamed');
  assert.ok(f, 'a finding for the renamed address');
  assert.match(f.text, /same Google id/);
  assert.strictEqual(f.serial, dev.serial);
  assert.deepStrictEqual([f.fixes[0].fn, f.fixes[0].args], ['joinPeople', [e, n]]);
  assert.ok(!all.some((x) => x.check === 'noAccount' && x.serial === dev.serial), 'the plain "no Google account" finding gives way');
  const r = app.fresh('joinPeople', e, n);
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.strictEqual(app.dev(dev.serial).person, n);
  assert.deepStrictEqual(flagsOf(app, [e, n]), [n]);
  assert.ok(app.rows('Audit_Hidden').some((h) => h.findingId === 'person:idle:' + n));
  assert.ok(!app.audit().findings.some((x) => x.check === 'renamed'), 'the finding is gone once joined');
  // the old address is no account any more, so the device cannot go back to it (rule 5)
  const u = app.fresh('undoTransaction', r.value.txId, '', {});
  assert.ok(!(u.value && u.value.ok), 'refused: ' + JSON.stringify(u.value && u.value.message));
  assert.match(f.facts, /cannot be undone/, 'and the finding said so before the click');
  assert.doesNotMatch(r.value.message, /Undo/, 'nor does the answer promise one');
});

test('a renamed address with only the student number to go on is offered as "check before joining"; only a name is the weakest and keeps the old finding', () => {
  const a = renamed();
  rename(a.app, a.e, a.n, (u) => { u.id = 'newid-1'; u.name.familyName = 'Chilton-Smith'; });
  const f = a.app.audit().findings.find((x) => x.check === 'renamed');
  assert.ok(f && /Same student number/.test(f.text) && /check before joining/.test(f.text), f && f.text);
  assert.ok(!a.app.audit().findings.some((x) => x.check === 'noAccount' && x.serial === a.dev.serial));

  const b = renamed();
  rename(b.app, b.e, b.n, (u) => { u.id = 'newid-2'; u.externalIds = [{ value: '000111' }]; }); // no id matches; the IIQ number is the old one too, so change it
  const iiq = b.app.coll('iiqUsers'), k = iiq.all().find((x) => String(x.Email).toLowerCase() === b.n);
  if (k) { k.SchoolIdNumber = '000111'; iiq.put(k.Email, k); }
  b.app.nightly('2026-12-12');
  const g = b.app.audit().findings.find((x) => x.check === 'renamed');
  assert.ok(g && /Only the name and school match/.test(g.text), g && g.text);
  assert.ok(b.app.audit().findings.some((x) => x.check === 'noAccount' && x.serial === b.dev.serial), 'the leaver fixes stay beside it');
});
