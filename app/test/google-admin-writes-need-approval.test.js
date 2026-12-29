// Approve waiting Google Admin writes (ADR-0005 rule 71): the District setting "Google Admin writes need approval", with a first live
// run day, holds every write in the Waiting queue until an admin approves it on Management -> Status, for the first week after that
// day. Approve and Reject work for one device or all of them; Reject is logged and leaves the record as it is (Audit then lists the
// difference). While approval is needed nothing drains. The bar at the top of every page (rule 90) reads the same queue.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

const setup = (values) => runCopies(makeApp({ as: ADMIN })).district(Object.assign({ needApproval: 'yes' }, values || {}));
function npsWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, n);
}
const bulk = (app, list) => app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
const calls = (app, method) => app.ctx.FakeControl.callCount('gadmin', method);
const google = (app, serial) => Object.assign({ annotatedUser: '', annotatedLocation: '' }, app.ctx.Services.gadmin().getDevice(serial));
const today = (app) => app.ctx.today_();
const day = (app, n) => app.ctx.addDays_(today(app), n);

test('with approval needed, a big change waits: its message says so, the rows say "wait", and nothing drains', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  app.ctx.FakeControl.resetCalls();
  const r = bulk(app, list);
  assert.ok(r.ok, r.message);
  assert.match(r.message, /^Saved\. Google Admin waits for an admin.s approval \(30 devices\)/);
  assert.ok(app.rows('Waiting').every((w) => w.approval === 'wait'));
  assert.strictEqual(app.ctx.Jobs.running().length, 0, 'the drain does not start');
  // "Write them now…" writes nothing either, and says why
  const c = app.call('catchUpGAdmin').value;
  assert.strictEqual(c.done, 0);
  assert.match(c.message, /30 devices need an admin.s approval first/);
  assert.strictEqual(calls(app), 0);
  const p = app.call('googleAdminProgress').value;
  assert.deepStrictEqual([p.waiting, p.approval, p.why], [30, 30, 'approval']);
});

test('Management -> Status lists every waiting write with what changes; only an admin sees it', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  const l = app.call('waitingWrites').value;
  assert.strictEqual(l.total, 30);
  assert.strictEqual(l.devices.length, 30);
  const d = l.devices.find((x) => x.serial === list[0].serial);
  assert.strictEqual(d.approval, 'wait');
  assert.ok(d.changes.some((c) => c.field === 'annotatedLocation' && /Spare/.test(c['new'])), JSON.stringify(d.changes));
  assert.ok(d.model);
  assert.deepStrictEqual([l.approval.needed, l.approval.until], [true, '']);
  assert.match(app.as(TECH).call('waitingWrites').error, /admin/i);
  assert.match(app.as(TECH).call('approveWaiting', [list[0].serial]).error, /admin/i);
  assert.match(app.as(TECH).call('rejectWaiting', null).error, /admin/i);
});

test('Approve for one device writes only that device; the first approval dates the first live run; Approve all writes the rest', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  const [a, b] = [list[0].serial, list[1].serial];
  const before = google(app, b).annotatedLocation;
  assert.strictEqual(app.ctx.District.get().values.liveFrom, '', 'no live run is dated yet');
  const r = app.call('approveWaiting', [a]).value;
  assert.deepStrictEqual([r.ok, r.changed], [true, 1]);
  assert.match(r.message, /1 device approved/);
  assert.strictEqual(app.ctx.District.get().values.liveFrom, today(app), 'the first approval is the first live run');
  assert.ok(app.rows('Log').some((l) => l.action === 'Approve Google Admin writes' && l.serial === a && l.system === 'GAdmin' && l.field === 'approval' && l['new'] === 'approved'));
  assert.ok(app.rows('Log').some((l) => l.action === 'District settings'), 'the setting change is logged');
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 29);
  assert.ok(!app.rows('Waiting').some((w) => w.serial === a));
  assert.match(google(app, a).annotatedLocation, /Spare/, 'the approved device was written');
  assert.strictEqual(google(app, b).annotatedLocation, before, 'the others were not');
  const all = app.call('approveWaiting').value;
  assert.strictEqual(all.changed, 29);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  list.forEach((d) => assert.match(google(app, d.serial).annotatedLocation, /Spare/, d.serial));
  assert.strictEqual(app.call('approveWaiting').value.changed, 0, 'nothing is left to approve');
});

test('Reject takes a device out of the queue, is logged, and leaves the record as it is; Audit then lists the difference', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const r = bulk(app, list);
  const s = list[0].serial;
  const before = google(app, s);
  const j = app.call('rejectWaiting', [s]).value;
  assert.deepStrictEqual([j.ok, j.changed], [true, 1]);
  assert.match(j.message, /1 device rejected/);
  assert.ok(!app.rows('Waiting').some((w) => w.serial === s));
  assert.strictEqual(app.rows('Waiting').length, 29);
  assert.ok(app.rows('Log').some((l) => l.action === 'Reject Google Admin writes' && l.serial === s && l.system === 'GAdmin' && l['new'] === 'rejected' && l.result === 'rejected'));
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === s).person, '', 'the record is as the change left it');
  assert.strictEqual(google(app, s).annotatedUser, before.annotatedUser, 'Google Admin was not touched');
  // every rejected device that Google Admin still names someone on shows in Audit: "Google Admin names X on S; the record says nobody"
  app.call('rejectWaiting', list.slice(1, 6).map((d) => d.serial));
  assert.ok(app.call('auditList', 'NPS').value.findings.some((f) => f.check === 'annotated' && list.slice(1, 6).some((d) => d.serial === f.serial) && /the record says nobody/.test(f.text)), 'Audit lists where Google Admin differs from the record');
  // Undo is possible whether or not other devices of the change still wait (it takes their waiting writes out of the queue)
  assert.ok(!app.call('undoPreview', r.txId).value.blocked);
  // Reject all
  const all = app.call('rejectWaiting').value;
  assert.strictEqual(all.changed, 24);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(app.ctx.GAdminQueue.progress().waiting, 0);
  assert.ok(!app.call('undoPreview', r.txId).value.blocked);
  assert.strictEqual(calls(app, 'patchDevice') + calls(app, 'moveDevices') + calls(app, 'deprovisionDevices'), 0, 'a rejection never writes to Google Admin');
});

test('a single-device change waits for approval too, and Approve writes it', () => {
  const app = setup();
  const d = npsWithCopy(app, 1)[0];
  const r = app.call('unassignDevice', d.serial).value;
  assert.ok(r.ok, r.message);
  assert.match(r.message, /Google Admin waits for an admin.s approval \(1 device\)/);
  assert.strictEqual(app.rows('Waiting').filter((w) => w.serial === d.serial)[0].approval, 'wait');
  assert.strictEqual(app.ctx.Jobs.running().length, 0);
  app.call('approveWaiting', [d.serial]);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.match(google(app, d.serial).annotatedLocation, /Spare/);
});

test('approval is needed for the first week after the first live run, then not; rows queued in that week keep waiting for their approval', () => {
  const app = setup({ liveFrom: '2026-12-20' });
  app.ctx.now_ = () => new Date('2026-12-22T15:00:00Z');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(app.ctx.GAdminQueue.approval())), { needed: true, until: '2026-12-27', from: '2026-12-20' });
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  assert.ok(app.rows('Waiting').every((w) => w.approval === 'wait'));
  app.ctx.now_ = () => new Date('2026-12-28T15:00:00Z'); // the week is over
  assert.strictEqual(app.ctx.GAdminQueue.approval().needed, false);
  assert.strictEqual(app.ctx.Actions.writesOn(), true);
  assert.strictEqual(app.ctx.GAdminQueue.kick(), false, 'what was queued in the week still waits to be approved');
  assert.strictEqual(app.rows('Waiting').length, 30);
  assert.strictEqual(app.call('catchUpGAdmin').value.done, 0);
  // a change made after the week goes straight through
  const later = npsWithCopy(app, 60).slice(30);
  const r = bulk(app, later);
  assert.match(r.message, /catching up/);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 30, 'only the new ones were written');
  assert.ok(app.rows('Waiting').every((w) => w.approval === 'wait'));
});

test('a blank first live run day means approval is needed until the first approval; an admin can turn the setting off, and new changes then go through', () => {
  const app = setup();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(app.ctx.GAdminQueue.approval())), { needed: true, until: '', from: '' });
  const off = app.call('saveDistrict', { needApproval: 'no' }).value;
  assert.strictEqual(off.fields.find((f) => f.key === 'needApproval').value, 'no');
  assert.strictEqual(app.ctx.GAdminQueue.approval().needed, false);
  const list = npsWithCopy(app, 30);
  const r = bulk(app, list);
  assert.match(r.message, /catching up/);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.match(app.call('saveDistrict', { needApproval: 'maybe' }).error, /yes or no/);
});

test('a real copy starts with approval needed and a test copy without it; the alert addresses must be district addresses', () => {
  const fake = makeApp({ as: ADMIN });
  assert.strictEqual(fake.ctx.District.sample().needApproval, 'no');
  fake.gas.state.props.SERVICES = 'real';
  fake.ctx.Settings.reload(); // a property set behind the app's back: the copy it read is dropped, as the next execution would
  assert.strictEqual(fake.ctx.District.sample().needApproval, 'yes');
  const app = makeApp({ as: ADMIN });
  assert.match(app.call('saveDistrict', { alertEmails: 'someone@gmail.com' }).error, /district addresses only/);
  assert.match(app.call('saveDistrict', { alertEmails: 'a@nssk12.org, b@nssk12.org, c@nssk12.org' }).error, /one or two email addresses/);
  const ok = app.call('saveDistrict', { alertEmails: 'A@nssk12.org, b@nssk12.org' }).value;
  assert.strictEqual(ok.fields.find((f) => f.key === 'alertEmails').value, 'a@nssk12.org, b@nssk12.org');
});

test('the bar reads the queue: waiting, written so far and the total, from any technician; it resets when nothing waits', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = npsWithCopy(app, 30);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(app.call('googleAdminProgress').value)).waiting, 0);
  bulk(app, list);
  const p = app.as(TECH).call('googleAdminProgress').value;
  assert.deepStrictEqual([p.waiting, p.total, p.written, p.approval], [30, 30, 0, 0]);
  // a page opened now carries it
  const html = app.ctx.doGet({ parameter: {} }).getContent();
  assert.match(html, /"gadmin":\{"waiting":30,"total":30,"written":0/);
  // ten written by hand: 10 of 30
  app.as(ADMIN);
  app.ctx.GAdminQueue.drain({ limit: 10 });
  const q = app.call('googleAdminProgress').value;
  assert.deepStrictEqual([q.waiting, q.total, q.written], [20, 30, 10]);
  drainQueue(app);
  app.ctx.GAdminQueue.drain({});
  const done = app.call('googleAdminProgress').value;
  assert.deepStrictEqual([done.waiting, done.total, done.written], [0, 0, 0]);
  assert.strictEqual(app.ctx.Settings.get('GADMIN_QUEUE'), '{}', 'the count starts again for the next run');
});
