// The Google Admin half of a change, as cheap as it can be (review-architecture.md B1 and M6): the Log rows of a
// transaction are saved in a few commits, not one per device; GAdmin_Copy is not reread for each device; a Sheets
// rate limit (429) is waited out once; the device ID getDevice found goes to the write. Counts, never timings.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

// The first n NPS devices with a user, in the nightly Google Admin copy as well.
function assignedWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && inCopy.has(d.serial)).slice(0, n);
}

function calls(app, fn) {
  const sheets = app.book.getSheets();
  sheets.forEach((s) => { s.reads = { whole: 0, ranges: 0, cells: 0 }; });
  const b0 = app.book.batchUpdates;
  const out = fn();
  const copy = app.book.getSheetByName('GAdmin_Copy').reads.whole;
  return { out, commits: app.book.batchUpdates - b0, copyReads: copy };
}

test('a bulk change to 25 devices saves their Google Admin Log rows in a few commits and rereads GAdmin_Copy a few times, not once per device', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = assignedWithCopy(app, 25);
  assert.strictEqual(list.length, 25);
  const c = calls(app, () => app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')));
  assert.ok(c.out.value && c.out.value.ok, c.out.error);
  // one for the record change with the queue, then one for each round of five devices (the failure limit), and one Log row each for the copy before and the copy after a bulk run
  assert.ok(c.commits <= 1 + Math.ceil(25 / 5) + 2, 'commits: ' + c.commits);
  assert.ok(c.copyReads <= 3 + 2 * Math.ceil(25 / 5), 'GAdmin_Copy reads: ' + c.copyReads); // the queue reads it once, each round twice (the device IDs, the values its save updates)
  // and the saved result is the same as ever: every device has its Log rows, and the copy shows what Google took
  const log = app.rows('Log').filter((l) => l.txId === c.out.value.txId && l.system === 'GAdmin');
  list.forEach((d) => {
    const mine = log.filter((l) => l.serial === d.serial);
    assert.ok(mine.some((l) => l.field === 'annotatedUser' && l.result === 'done'), d.serial + ' has no annotatedUser row');
    assert.strictEqual(app.rows('GAdmin_Copy').find((g) => g.serial === d.serial).annotatedUser, mine.find((l) => l.field === 'annotatedUser')['new'], d.serial + "'s copy row");
  });
});

test('a batch is saved before the next batch starts: stopped after 12 devices, the first ten have their rows', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = assignedWithCopy(app, 12);
  const g = app.ctx.Services.gadmin();
  const patch = g.patchDevice;
  let n = 0;
  g.patchDevice = function () { if (++n === 11) throw new Error('the execution was cut off here'); return patch.apply(g, arguments); };
  app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
  const logged = new Set(app.rows('Log').filter((l) => l.system === 'GAdmin' && l.field === 'annotatedUser').map((l) => l.serial));
  assert.ok(list.slice(0, 10).every((d) => logged.has(d.serial)), 'the first ten devices are in the Log');
});

test('a device whose Google Admin answer is "unknown" is in the Log at once, whatever the batch holds', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const d = assignedWithCopy(app, 1)[0];
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 'timeout' });
  const r = app.call('runBulk', 'unassign', '', d.serial).value;
  assert.ok(r.ok, r.message);
  assert.ok(app.rows('Log').some((l) => l.txId === r.txId && l.system === 'GAdmin' && l.result === 'unknown'));
});

// --- the Sheets API's rate limit ------------------------------------------------------------------------

test('a Sheets 429 is waited out once and the write is sent again', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  app.book.rateLimited = 1;
  const row = S.read('Devices').find((d) => d.serial === 'FXVM0SD');
  S.commit({ updates: [{ tab: 'Devices', row: row._row, record: Object.assign({}, row, { room: 'Room 3' }) }] });
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'FXVM0SD').room, 'Room 3');
  assert.deepStrictEqual(Array.from(app.gas.state.slept), [S.RATE_WAIT_MS]);
});

test('a second 429 in a row is an error: one retry, not a loop', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  app.book.rateLimited = 2;
  const row = S.read('Devices').find((d) => d.serial === 'FXVM0SD');
  assert.throws(() => S.commit({ updates: [{ tab: 'Devices', row: row._row, record: Object.assign({}, row, { room: 'Room 3' }) }] }), /Quota exceeded/);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'FXVM0SD').room, row.room, 'nothing was written');
  assert.strictEqual(app.gas.state.slept.length, 1);
});

test('inside the lock a 429 waits seconds, not a minute, so the other technicians are not kept out', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  app.book.rateLimited = 1;
  const row = S.read('Devices').find((d) => d.serial === 'FXVM0SD');
  S.withLock(() => S.commit({ updates: [{ tab: 'Devices', row: row._row, record: Object.assign({}, row, { room: 'Room 3' }) }] }));
  assert.deepStrictEqual(Array.from(app.gas.state.slept), [S.RATE_WAIT_LOCKED_MS]);
});

test('an error that is not a rate limit is not retried', () => {
  const app = makeApp({ as: TECH });
  app.book.failNextBatch = true;
  assert.throws(() => app.ctx.Store.commit({ appends: [{ tab: 'Debug_Log', record: { when: 'x', level: 'warn', where: 'w', message: 'm' } }] }), /injected failure/);
  assert.strictEqual(app.gas.state.slept.length, 0);
});

test('a 429 on the Log save of a Google Admin write does not lose the Log row', () => {
  const app = runCopies(makeApp({ as: TECH }));
  const d = assignedWithCopy(app, 1)[0];
  const g = app.ctx.Services.gadmin();
  const patch = g.patchDevice;
  g.patchDevice = function () { const r = patch.apply(g, arguments); app.book.rateLimited = 1; return r; }; // the limit hits as the Log is saved
  const r = app.call('unassignDevice', d.serial, {}).value;
  assert.ok(r.ok, r.message);
  assert.ok(app.rows('Log').some((l) => l.txId === r.txId && l.system === 'GAdmin' && l.field === 'annotatedUser' && l.result === 'done'));
});

// --- the device ID --------------------------------------------------------------------------------------

function recordWrites(app) {
  const g = app.ctx.Services.gadmin(), seen = [];
  ['getDevice', 'getDevices', 'patchDevice', 'patchDevices', 'moveDevices', 'deprovisionDevice', 'deprovisionDevices'].forEach((m) => {
    const orig = g[m];
    g[m] = function () { seen.push({ m, args: Array.from(arguments) }); return orig.apply(g, arguments); };
  });
  return seen;
}

test('the device ID getDevice found goes to the patch and the move, so a write needs no search of its own', () => {
  const app = runCopies(makeApp({ as: TECH }));
  const d = assignedWithCopy(app, 1)[0];
  const id = app.ctx.Services.gadmin().getDevice(d.serial).deviceId;
  assert.ok(id);
  const seen = recordWrites(app);
  const r = app.call('unassignDevice', d.serial, {}).value;
  assert.ok(r.ok, r.message);
  const patch = seen.find((x) => x.m === 'patchDevices'), move = seen.find((x) => x.m === 'moveDevices'), read = seen.find((x) => x.m === 'getDevices');
  assert.strictEqual(read.args[0][0].deviceId, id, 'the read goes by the ID the nightly copy holds');
  assert.strictEqual(patch.args[0][0].deviceId, id);
  if (move) assert.strictEqual(move.args[2][d.serial], id);
  assert.strictEqual(seen.filter((x) => x.m === 'getDevice').length, 0, 'no search for the device');
});

test('deleting a device blanks and deprovisions it by the same device ID', () => {
  const app = runCopies(makeApp({ as: TECH }));
  const d = assignedWithCopy(app, 1)[0];
  const id = app.ctx.Services.gadmin().getDevice(d.serial).deviceId;
  const seen = recordWrites(app);
  const r = app.call('deleteDevice', d.serial, 'lost: test', { warrantyOk: true }).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(seen.find((x) => x.m === 'patchDevices').args[0][0].deviceId, id);
  assert.strictEqual(seen.find((x) => x.m === 'deprovisionDevices').args[0][0].deviceId, id);
  assert.strictEqual(app.ctx.Services.gadmin().getDevice(d.serial).status, 'DEPROVISIONED');
});

test('the fake Google Admin answers 404 to a write with another device\'s ID, as Google does', () => {
  const app = makeApp({ as: TECH });
  const g = app.ctx.Services.gadmin();
  const other = g.getDevice('FX1XDZU').deviceId;
  assert.throws(() => g.patchDevice('FXVM0SD', { notes: 'x' }, other), (e) => e.status === 404);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(g.moveDevices(['FXVM0SD'], '/NPS/Spares', { FXVM0SD: other }))), [{ serial: 'FXVM0SD', result: 'refused', reason: 'notFound' }]);
  assert.throws(() => g.deprovisionDevice('FXVM0SD', 'retiring_device', other), (e) => e.status === 404);
  assert.ok(g.patchDevice('FXVM0SD', { notes: 'x' }, g.getDevice('FXVM0SD').deviceId), 'its own ID is fine');
});
