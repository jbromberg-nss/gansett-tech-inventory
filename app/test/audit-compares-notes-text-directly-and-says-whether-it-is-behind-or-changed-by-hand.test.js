// Audit compares the device notes text (the part before the history) directly, whenever the tool has written the notes of a device or the
// record has notes. A write that never arrived (a read that timed out, a Reject, a device added with notes before it was enrolled) is "behind",
// never "changed by hand"; text typed in Google Admin after the tool's last write is "changed by hand". What the queue still holds is left alone.
'use strict';

const assert = require('assert');
const { fresh, assigned, show } = require('./writes-helpers');

const notesFinding = (app, s) => app.findings(s).find((f) => /otes/.test(f.text) && (f.check === 'behind' || f.check === 'outside'));

test('a notes edit whose Google Admin read timed out stays queued, is written at the next run, and no finding blames anyone', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.ok('resyncDevice', d.serial, {}); app.tick();
  app.fail('getDevice', 'timeout');
  app.ok('editDevice', d.serial, { notes: 'Hinge cracked, keep' }, {});
  assert.strictEqual(app.waiting(d.serial).length, 1);
  app.night();
  assert.ok(!notesFinding(app, d.serial), show(app.findings(d.serial)));
  app.ok('catchUpGAdmin');
  assert.strictEqual(app.text(d.serial), 'Hinge cracked, keep');
});

test('a notes edit an admin rejected is listed by Audit as behind, as the Reject message says', () => {
  const app = fresh({ needApproval: 'yes', liveFrom: '2026-12-08' });
  const d = assigned(app)[0];
  app.ok('editDevice', d.serial, { notes: 'Hinge cracked, keep' }, {});
  const r = app.ok('rejectWaiting', [d.serial]);
  assert.match(r.message, /Audit lists what Google Admin differs on/);
  app.night();
  const f = app.findings(d.serial).find((x) => x.check === 'behind');
  assert.ok(f && /notes/i.test(f.text), 'rejected, and Audit lists nothing: ' + show(app.findings(d.serial)));
  app.ok(f.fixes[0].fn, ...f.fixes[0].args); // the approval week: the fix waits for an admin too
  app.ok('approveWaiting', null);
  app.drain();
  assert.strictEqual(app.text(d.serial), 'Hinge cracked, keep');
});

test('after a missed notes write, an unrelated edit does not blame a person or offer to wipe the record\'s notes', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.ok('resyncDevice', d.serial, {}); app.tick();
  app.fail('getDevice', 'timeout');
  app.ok('editDevice', d.serial, { notes: 'Hinge cracked, keep' }, {});
  app.tick();
  app.ok('editDevice', d.serial, { model: 'Test Chromebook 2' }, {});
  app.night();
  const out = app.findings(d.serial).find((x) => x.check === 'outside');
  assert.ok(!out, 'false finding: ' + (out && out.text));
});

test('a device added with notes before it is enrolled is not blamed on a person after its first unrelated edit', () => {
  const app = fresh();
  app.ok('addDevice', { serial: 'FXNEW77', school: 'NPS', role: 'spare', model: 'Test Chromebook', notes: 'Donated, no charger' }, {});
  const store = app.ctx.fakeData_(), like = store.get('gadminDevices', assigned(app)[0].serial);
  const dev = Object.assign({}, JSON.parse(JSON.stringify(like)), { serialNumber: 'FXNEW77', deviceId: 'dev-new-77', orgUnitPath: '/NPS/Students/Spares' });
  ['annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes', 'recentUsers'].forEach((k) => delete dev[k]);
  store.put('gadminDevices', 'FXNEW77', dev);
  app.night();
  app.ok('editDevice', 'FXNEW77', { room: 'Closet' }, {});
  app.night();
  assert.ok(!app.findings('FXNEW77').some((x) => x.check === 'outside'), show(app.findings('FXNEW77')));
});

test('text typed in Google Admin after the tool wrote the notes is found as changed by hand', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.ok('editDevice', d.serial, { notes: 'Hinge cracked, keep' }, {});
  app.g().patchDevice(d.serial, { notes: 'Loaned to the art room' + app.google(d.serial).notes.slice(app.text(d.serial).length) });
  app.night();
  const f = app.findings(d.serial).find((x) => x.check === 'outside');
  assert.ok(f && /notes is "Loaned to the art room"/i.test(f.text), show(app.findings(d.serial)));
});

test('30 unassigns waiting for approval make no findings for the fields that wait', () => {
  const app = fresh({ needApproval: 'yes', liveFrom: '2026-12-08' });
  const list = assigned(app, 30);
  list.forEach((d) => app.g().patchDevice(d.serial, { annotatedUser: app.ctx.Core.annotatedUser(app.ctx.Actions.person(app.rows('People').find((p) => p.email === d.person))) }));
  app.night();
  app.ok('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
  app.tick();
  const mine = new Set(list.map((d) => d.serial));
  const found = app.call('auditList', '').value.findings.filter((f) => mine.has(f.serial) && (f.check === 'ou' || f.check === 'annotated'));
  assert.strictEqual(found.length, 0, 'findings about fields already in Waiting: ' + show(found));
});
