// The Import review has one tick, "Also write these to Google Admin": off until the first live run is dated, on after that. Without it the record and
// the Log are saved, nothing is queued, and the Audit lists the differences (its batch fix writes them later, in steps). A day-one import of
// thousands of devices therefore never fills the Waiting list.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

function setup(district) {
  const app = makeApp({ as: ADMIN }).schools();
  app.ctx.now_ = () => new Date('2026-12-09T15:00:00.000Z'); // the first week of approval is running
  if (district) app.district(district);
  runCopies(app);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  // devices the record does not hold yet (a Chromebook enrolled since the last nightly copy could be in Google Admin, so each is queued when the tick is on)
  app.serials = ['ZZIMP0001', 'ZZIMP0002', 'ZZIMP0003', 'ZZIMP0004'];
  app.file = 'Serial,Model,School,Role\n' + app.serials.map((s) => [s, 'Chromebook 11 G9', 'NPS', 'spare'].join(',')).join('\n');
  return app;
}

test('before the first live run is dated the review says the tick starts off, and an import queues nothing', () => {
  const app = setup();
  const p = app.call('previewImport', app.file, 'devices', {}).value;
  assert.strictEqual(p.googleDefault, false, 'the page\'s tick starts unticked');
  const r = app.call('runImport', app.file, 'devices', {}, '').value;
  assert.ok(r.ok, r.message);
  app.serials.forEach((s) => assert.ok(app.dev(s), s + ' is in the record'));
  assert.strictEqual(app.rows('Waiting').length, 0, 'nothing is queued for Google Admin');
  assert.strictEqual(app.rows('Log').filter((l) => l.txId === r.txId && l.system === 'Record').length > 0, true, 'the Log has the import');
  assert.strictEqual(app.rows('Log').filter((l) => l.txId === r.txId && l.system === 'GAdmin').length, 0, 'no Google Admin row at all');
  assert.match(r.message, /Google Admin was not written, as chosen: nothing is queued for it\. Audit lists where Google Admin differs/);
  assert.match(r.message, /^Imported \d+ devices?\./);
});

test('after the first live run is dated the tick starts on, and the import queues each device', () => {
  const app = setup({ needApproval: 'yes', liveFrom: '2026-12-09' });
  assert.strictEqual(app.call('previewImport', app.file, 'devices', {}).value.googleDefault, true);
  const r = app.call('runImport', app.file, 'devices', {}, '').value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(app.rows('Waiting').length, app.serials.length, 'each device waits for approval');
  assert.doesNotMatch(r.message, /was not written, as chosen/);
});

test('the admin\'s own choice beats the default, either way', () => {
  const on = setup();
  const a = on.call('runImport', on.file, 'devices', {}, '', { google: true }).value;
  assert.ok(a.ok, a.message);
  assert.ok(on.rows('Waiting').length + on.rows('Log').filter((l) => l.txId === a.txId && l.system === 'GAdmin').length >= 1, 'ticked on day one: it is written or queued');
  const off = setup({ needApproval: 'yes', liveFrom: '2026-12-09' });
  const b = off.call('runImport', off.file, 'devices', {}, '', { google: false }).value;
  assert.ok(b.ok, b.message);
  assert.strictEqual(off.rows('Waiting').length, 0, 'unticked: nothing is queued');
});

test('an unticked import of assignments saves the record and queues nothing; Audit lists the difference', () => {
  const app = setup();
  const idle = app.rows('People').filter((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email))[0];
  const spare = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && app.rows('GAdmin_Copy').some((c) => c.serial === d.serial && c.status === 'ACTIVE'))[0];
  const r = app.call('runImport', 'Action,Serial,Email\nassign,' + spare.serial + ',' + idle.email, 'assignments', {}, '', { google: false }).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(app.dev(spare.serial).person, idle.email, 'the record has it');
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.match(r.message, /Google Admin was not written, as chosen/);
  const found = app.call('auditList', '').value.findings.filter((f) => f.serial === spare.serial || (f.devices || []).includes(spare.serial));
  assert.ok(found.length >= 1, 'Audit lists where Google Admin differs');
});
