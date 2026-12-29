// A change to many devices saves the record and its Log at once and makes no Google Admin call while the technician waits: each
// device's Google Admin write goes into the Waiting queue (in the same commit), and a timed job drains it in batches
// (ADR-0005 rules 71 and 90; T75). The fakes count requests, so "300 devices took about 320 requests, not about 1,500" is a test.
// What is written is what the record says when the job runs (architecture review M1), never what was queued.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

const setup = () => runCopies(makeApp({ as: ADMIN }));

// NPS devices (with a user, unless anyDevice) that the nightly Google Admin copy lists (the queue works from that copy).
function npsWithCopy(app, n, anyDevice) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && (anyDevice || d.person) && inCopy.has(d.serial)).slice(0, n);
}

// Devices a Change room run can change. An assigned device has no room (owner decision 2026-12-28), so the ones picked are made spares in the
// record first (no user), the way a bulk run would find a device that can hold a room.
function roomHolders(app, n, anyDevice) {
  const list = npsWithCopy(app, n, anyDevice);
  const sh = app.gas.book.getSheetByName('Devices'), head = sh.rows[0];
  list.forEach((d) => {
    const row = sh.rows.find((r, i) => i > 0 && r[head.indexOf('Serial')] === d.serial);
    row[head.indexOf('Role')] = 'spare';
    row[head.indexOf('Person')] = '';
  });
  return app.rows('Devices').filter((d) => list.some((x) => x.serial === d.serial));
}

// The timed job, run to its end the way the trigger's ticks would.
function drain(app) {
  for (let i = 0; i < 60 && app.ctx.Jobs.running().length; i++) {
    const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
    if (!trig) break;
    app.call('jobTick', { triggerUid: trig.getUniqueId() });
  }
}

const calls = (app, method) => app.ctx.FakeControl.callCount('gadmin', method);
const google = (app, serial) => Object.assign({ annotatedUser: '', annotatedLocation: '', annotatedAssetId: '', notes: '' }, app.ctx.Services.gadmin().getDevice(serial));

test('a change to more devices than the setting allows makes no Google Admin call: the record, the Log and the Waiting rows are saved together', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  assert.strictEqual(list.length, 30);
  app.ctx.FakeControl.resetCalls();
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok, r.message);
  assert.match(r.message, /^Saved\. Google Admin is catching up: 0 of 30 written\./);
  assert.strictEqual(r.gadminQueue.waiting, 30);
  assert.strictEqual(calls(app), 0, 'no Google Admin request while the technician waits');
  // the record changed at once
  list.forEach((d) => assert.strictEqual(app.rows('Devices').find((x) => x.serial === d.serial).person, '', d.serial));
  // one Waiting row for each device, under the transaction, with the device ID from the copy and what was meant
  const waiting = app.rows('Waiting');
  assert.strictEqual(waiting.length, 30);
  const copy = {};
  app.rows('GAdmin_Copy').forEach((c) => { copy[c.serial] = c; });
  waiting.forEach((w) => {
    assert.strictEqual(w.txId, r.txId);
    assert.strictEqual(w.tech, ADMIN);
    assert.strictEqual(w.deviceId, copy[w.serial].deviceId);
    assert.strictEqual(w.approval, '');
    const f = JSON.parse(w.fields);
    assert.ok(f.rows.some((x) => x.field === 'annotatedUser' && x.old === copy[w.serial].annotatedUser), w.serial + ' keeps what it meant to change');
  });
  // the Log says "waiting" for each of those writes
  const log = app.rows('Log').filter((l) => l.txId === r.txId && l.system === 'GAdmin');
  assert.ok(log.length >= 30 && log.every((l) => l.result === 'waiting'), 'the Log rows wait');
  // and Google Admin still holds the old values
  list.forEach((d) => assert.strictEqual(google(app, d.serial).annotatedUser, copy[d.serial].annotatedUser));
  assert.ok(app.ctx.Jobs.running().some((j) => j.name === 'gadmin-drain'), 'the timed job is started');
});

test('the timed job writes the queue in the background, logs each result under the transaction that queued it, and the Waiting rows go', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  drain(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(app.ctx.GAdminQueue.progress().waiting, 0);
  const done = app.rows('Log').filter((l) => l.txId === r.txId && l.system === 'GAdmin' && l.result === 'done');
  list.forEach((d) => {
    const mine = done.filter((l) => l.serial === d.serial);
    assert.ok(mine.some((l) => l.field === 'annotatedUser'), d.serial + ' has a done annotatedUser row');
    assert.strictEqual(google(app, d.serial).annotatedUser, mine.find((l) => l.field === 'annotatedUser')['new']);
    assert.strictEqual(app.rows('GAdmin_Copy').find((c) => c.serial === d.serial).annotatedUser, google(app, d.serial).annotatedUser, 'the copy follows what Google took');
  });
  assert.ok(done.every((l) => l.tech === ADMIN), 'the Log names the technician who made the change');
  // the Undo is allowed now that nothing waits, and puts the devices back
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
});

test('300 devices queue with no request and drain in about 600 requests in 30 batches: each device is read once by its ID and written once, with no search', () => {
  const app = setup();
  const list = roomHolders(app, 300, true);
  assert.strictEqual(list.length, 300);
  app.roomy(list.filter((d) => d.role === 'assigned').map((d) => d.serial)); // an assigned device holds no room, so a room change would write nothing
  app.ctx.FakeControl.resetCalls();
  const r = app.call('runBulk', 'room', 'Room 9', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(calls(app), 0, 'queued without a request');
  assert.strictEqual(app.rows('Waiting').length, 300);
  drain(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(calls(app, 'getDevice'), 300, 'Google Admin is read before it is written, once for each device (by the ID the nightly copy holds)');
  assert.ok(calls(app) >= 600 && calls(app) <= 640, 'requests: ' + calls(app));
  assert.strictEqual(calls(app, 'fetchAll'), 30, 'the reads and the patches each go out in fetchAll chunks of 20');
  list.forEach((d) => assert.match(google(app, d.serial).notes, /room/i, d.serial));
});

test('a change to as many devices as the setting allows, or fewer, still writes at once', () => {
  const app = setup();
  const list = npsWithCopy(app, 25);
  app.ctx.FakeControl.resetCalls();
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.message.indexOf('catching up'), -1);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(calls(app, 'patchDevice'), 25);
  // and one device is one device
  const one = npsWithCopy(app, 40).pop();
  app.ctx.FakeControl.resetCalls();
  assert.ok(app.call('unassignDevice', one.serial).value.ok);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.ok(calls(app, 'patchDevice') >= 1);
});

test('the setting for "big" is in the District settings: lowered to 5, a change to 6 devices queues', () => {
  const app = setup().district({ bigRun: '5' });
  const list = npsWithCopy(app, 6);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.match(r.message, /catching up: 0 of 6 written/);
  assert.strictEqual(app.rows('Waiting').length, 6);
});

test('a device the nightly copy does not list yet is queued too, and the drain finds it by its serial instead of skipping it', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const gone = list[0].serial;
  const row = app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === gone);
  app.ctx.Store.commit({ deletes: [{ tab: 'GAdmin_Copy', row: row._row }] });
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(app.rows('Waiting').length, 30, 'it waits with the others: no copy row does not mean it is not in Google Admin');
  assert.match(r.message, /0 of 30 written/);
  app.ctx.FakeControl.resetCalls();
  drain(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(calls(app, 'getDevice'), 30, 'every device is read: the one the copy does not list is found by its serial');
  assert.strictEqual(google(app, gone).annotatedUser, '', 'and it was written');
});

test('a device Google Admin has never heard of leaves the queue after the one look-up, and a Windows device is not queued at all', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const gone = list[0].serial, win = list[1].serial;
  const copy = (serial) => app.ctx.Store.read('GAdmin_Copy').find((c) => c.serial === serial);
  app.ctx.Store.commit({ deletes: [{ tab: 'GAdmin_Copy', row: copy(gone)._row }, { tab: 'GAdmin_Copy', row: copy(win)._row }] });
  app.ctx.Store.commit({ appends: [{ tab: 'PDQ_Copy', record: Object.assign(app.ctx.Schema.toObject('PDQ_Copy', app.ctx.Schema.toRow('PDQ_Copy', {})), { serial: win }) }] });
  const g = app.ctx.Services.gadmin(), look = g.getDevice, many = g.getDevices;
  g.getDevice = function (serial) { return serial === gone ? null : look.call(this, serial); }; // Google Admin does not know this one
  g.getDevices = function (items) { return many.call(this, items).map((a) => (a.serial === gone ? { serial: gone, result: 'done', device: null } : a)); };
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(app.rows('Waiting').length, 29, 'the Windows device is not queued (Google Admin has no part in it)');
  assert.ok(!app.rows('Waiting').some((w) => w.serial === win));
  drain(app);
  g.getDevice = look; g.getDevices = many;
  assert.strictEqual(app.rows('Waiting').length, 0, 'the unknown device did not stay: nothing to write to');
  assert.ok(app.rows('Log').some((l) => l.serial === gone && l['new'] === 'not in Google Admin'), 'the Log says so');
});

test('an older queued write puts the record\'s current values on the device, not the values it queued (review M1)', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const x = list[0].serial;
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  const queued = JSON.parse(app.rows('Waiting').find((w) => w.serial === x).fields).rows.find((f) => f.field === 'annotatedLocation')['new'];
  assert.match(queued, /\(Spare\)/, 'the queued write says the device is a spare');
  // before the job runs, another change gives the device to someone else: the record now says so
  const person = app.rows('People').find((p) => p.role === 'student' && !app.rows('Devices').some((d) => d.person === p.email));
  const a = app.call('assignDevice', x, person.email).value;
  assert.ok(a.ok || a.ask || a.confirm || a.asks, JSON.stringify(a).slice(0, 200));
  const rec = app.rows('Devices').find((d) => d.serial === x);
  assert.strictEqual(rec.person, person.email, 'the record holds the newer change');
  drain(app);
  const want = app.ctx.Plan.gadminTarget(rec, app.ctx.Actions.person(person), '');
  assert.ok(want.annotatedUser);
  assert.strictEqual(google(app, x).annotatedUser, want.annotatedUser, 'Google Admin holds the record\'s user, not the queued blank');
  assert.strictEqual(google(app, x).annotatedLocation, want.annotatedLocation, 'and the record\'s location, not the queued spare text');
  assert.notStrictEqual(google(app, x).annotatedLocation, queued);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.ok(r.ok);
});

test('writes switched off: both queued writes of one device are written once, from the record, when they are switched on', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const x = list[0].serial;
  assert.ok(app.call('setGAdminWrites', false, 'testing').value.on === false);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.match(r.message, /Google Admin waits: writes are off\./);
  const person = app.rows('People').find((p) => p.role === 'student' && !app.rows('Devices').some((d) => d.person === p.email));
  app.call('assignDevice', x, person.email);
  assert.strictEqual(app.rows('Waiting').filter((w) => w.serial === x).length, 2, 'two transactions queued a write for it');
  assert.strictEqual(app.ctx.GAdminQueue.progress().waiting, 30, 'but it is one device');
  app.ctx.FakeControl.resetCalls();
  assert.strictEqual(app.ctx.Jobs.running().length, 0, 'nothing drains while writes are off');
  app.call('setGAdminWrites', true);
  drain(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  const rec = app.rows('Devices').find((d) => d.serial === x);
  assert.strictEqual(google(app, x).annotatedUser, app.ctx.Plan.gadminTarget(rec, app.ctx.Actions.person(person), '').annotatedUser);
});

test('a deleted device in a big run is blanked first and deprovisioned in batches of 50', () => {
  const app = setup();
  const list = npsWithCopy(app, 60);
  app.ctx.FakeControl.resetCalls();
  const r = app.call('runBulk', 'delete', 'broken: test', list.map((d) => d.serial).join(' '), { warrantyOk: true }).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(calls(app), 0);
  assert.strictEqual(app.rows('Waiting').length, 60);
  drain(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(calls(app, 'deprovisionDevices'), 2, '60 devices, 50 to a call');
  list.forEach((d) => {
    const g = google(app, d.serial);
    assert.strictEqual(g.status, 'DEPROVISIONED', d.serial);
    assert.strictEqual(g.annotatedUser, '');
  });
});

test('a device whose write fails stays in Waiting with the error, shows on Status, and "Write them now…" tries it again', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const bad = list[3].serial;
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  // one device's patch is refused once
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 400, times: 1, skip: 3 });
  drain(app);
  const left = app.rows('Waiting');
  assert.strictEqual(left.length, 1);
  assert.strictEqual(left[0].serial, bad);
  assert.match(left[0].error, /refused/i);
  assert.strictEqual(left[0].tries, '1');
  const st = app.call('status').value;
  assert.strictEqual(st.waiting, 1);
  assert.strictEqual(st.gadmin.queue.failed, 1);
  const list2 = app.call('waitingWrites').value;
  assert.strictEqual(list2.devices[0].serial, bad);
  assert.match(list2.devices[0].error, /refused/i);
  assert.ok(app.rows('Log').some((l) => l.txId === r.txId && l.serial === bad && l.result === 'refused'));
  // Undo is not blocked by a write that waits (owner decision, 2026-12-28: it takes the write out of the queue), and "Write them now…" writes it
  assert.ok(!app.call('undoPreview', r.txId).value.blocked);
  const c = app.call('catchUpGAdmin').value;
  assert.strictEqual(c.done, 1);
  assert.strictEqual(c.left, 0);
  assert.strictEqual(app.rows('Waiting').length, 0);
});

test('the Jobs table knows the drain, and the nightly run starts it again for what is left', () => {
  const app = setup();
  assert.strictEqual(typeof app.ctx.Jobs.handler('gadmin-drain'), 'function');
  const list = npsWithCopy(app, 30);
  app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
  app.ctx.Jobs.cancel('gadmin-drain');
  assert.strictEqual(app.ctx.Jobs.running().length, 0);
  assert.strictEqual(app.rows('Waiting').length, 30);
  app.as(app.gas.state.owner).call('installTriggers');
  const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'nightly');
  assert.ok(trig, 'the nightly trigger is installed');
  const n = app.call('nightly', { triggerUid: trig.getUniqueId() });
  assert.ok(!n.error, n.error);
  assert.ok(app.ctx.Jobs.running().some((j) => j.name === 'gadmin-drain'), 'the nightly run starts the drain');
});
