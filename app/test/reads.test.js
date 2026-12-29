// What a page call costs in Sheet reads. Stable counts, never timings: the fake Sheet counts every
// whole-tab read and every cell it hands out, so a test can say "each tab once, each Log column once".
// The tool runs as one account with 60 Sheets API requests a minute and a 6-minute limit, and the Log
// grows by about 250,000 rows a year (research/review-architecture.md H2, review-quality.md H3).
'use strict';

const assert = require('assert');
const vm = require('vm');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

// Zero every tab's counters, run fn, and say what was read.
function counted(app, fn) {
  const sheets = app.book.getSheets();
  sheets.forEach((s) => { s.reads = { whole: 0, ranges: 0, cells: 0 }; });
  const before = { batchUpdates: app.book.batchUpdates, batchGets: app.book.batchGets || 0 };
  const result = fn();
  const whole = {}, cells = {};
  let total = 0;
  sheets.forEach((s) => { if (s.reads.whole) { whole[s.getName()] = s.reads.whole; total += s.reads.whole; } cells[s.getName()] = s.reads.cells; });
  return { result, whole, cells, total, commits: app.book.batchUpdates - before.batchUpdates, batchGets: (app.book.batchGets || 0) - before.batchGets };
}

// n Log rows over the fixture serials, so a scan has something to read (fake data only).
function fillLog(app, n) {
  const devs = app.rows('Devices'), L = app.book.tab('Log');
  for (let i = 0; i < n; i++) {
    const d = devs[i % devs.length];
    L.push(app.ctx.Schema.toRow('Log', {
      txId: 'tx-2026010100000' + (i % 10) + '-' + (i % 97), when: new Date(Date.UTC(2026, 0, 1) + i * 600000).toISOString(), tech: TECH,
      action: i % 2 ? 'Edit room' : 'Assign', serial: d.serial, person: '', system: i % 3 ? 'Record' : 'GAdmin', field: i % 3 ? 'room' : 'annotatedUser',
      old: '', 'new': 'x' + i, result: 'done'
    }));
  }
}

test('an Audit load reads each tab once and each Log column once', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  fillLog(app, 300);
  app.as(TECH);
  const logRows = app.rows('Log').length;
  const c = counted(app, () => app.call('auditList', ''));
  assert.ok(c.result.value && c.result.value.findings.length > 10, c.result.error);
  Object.keys(c.whole).forEach((tab) => assert.strictEqual(c.whole[tab], 1, tab + ' was read ' + c.whole[tab] + ' times'));
  assert.ok(!c.whole.Log, 'the Log is never read whole');
  // The Audit looks back through 7 Log columns; one scan reads each of them once (plus the header check).
  const width = app.ctx.Schema.tabs.Log.length;
  assert.ok(c.cells.Log <= 7 * logRows + 2 * width, 'Log cells read: ' + c.cells.Log + ' for ' + logRows + ' rows');
});

test('a second Audit load reads no more than the first, and a school filter does not read more', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  fillLog(app, 120);
  app.as(TECH);
  const a = counted(app, () => app.call('auditList', 'NPS'));
  const b = counted(app, () => app.call('auditList', ''));
  Object.keys(b.whole).forEach((tab) => assert.strictEqual(b.whole[tab], 1, tab));
  assert.ok(b.total <= a.total);
  assert.strictEqual(b.cells.Log, a.cells.Log);
});

test('inside one page call a tab is read from the Sheet once, however often the code asks for it', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  const c = counted(app, () => S.memoize(() => {
    const first = S.read('Devices');
    const second = S.read('Devices');
    assert.strictEqual(first.length, second.length);
    assert.notStrictEqual(first[0], second[0], 'each caller gets its own row objects, so one caller cannot change what the next reads');
    first[0].room = 'changed by the first caller';
    assert.notStrictEqual(S.read('Devices')[0].room, 'changed by the first caller');
  }));
  assert.strictEqual(c.whole.Devices, 1);
});

test('outside a page call nothing is remembered, so a read always sees the Sheet as it is', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  const c = counted(app, () => { S.read('Devices'); S.read('Devices'); });
  assert.strictEqual(c.whole.Devices, 2);
});

test('a commit makes the next read of the tabs it touched fresh and leaves the other tabs remembered', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  const dev = app.rows('Devices').find((d) => d.serial === 'FXVM0SD');
  const c = counted(app, () => S.memoize(() => {
    S.read('Devices'); S.read('People');
    const row = S.read('Devices').find((d) => d.serial === 'FXVM0SD');
    S.commit({ updates: [{ tab: 'Devices', row: row._row, record: Object.assign({}, row, { room: 'Room 9' }) }] });
    assert.strictEqual(S.read('Devices').find((d) => d.serial === 'FXVM0SD').room, 'Room 9', 'its own write is visible at once');
    S.read('People');
  }));
  assert.strictEqual(c.whole.Devices, 2);
  assert.strictEqual(c.whole.People, 1);
  assert.ok(dev);
});

test('the lock hands out a fresh read: what another execution wrote before the lock was taken is seen inside it', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  S.memoize(() => {
    const before = S.read('Devices').find((d) => d.serial === 'FXVM0SD');
    // another technician's save lands between our read and our lock
    const sh = app.book.getSheetByName('Devices');
    const idx = app.ctx.Schema.tabs.Devices.map(app.ctx.Schema.key).indexOf('room');
    sh.rows[before._row - 1][idx] = 'Room 12';
    assert.strictEqual(S.read('Devices').find((d) => d.serial === 'FXVM0SD').room, before.room, 'remembered while no lock was taken');
    S.withLock(() => assert.strictEqual(S.read('Devices').find((d) => d.serial === 'FXVM0SD').room, 'Room 12'));
    assert.strictEqual(S.read('Devices').find((d) => d.serial === 'FXVM0SD').room, 'Room 12');
  });
});

test('a remembered read expires, so a long job never works from a stale tab', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  const clock = vm.runInContext('Date', app.ctx); // the app's own Date, not node's
  const real = clock.now;
  const c = counted(app, () => S.memoize(() => {
    S.read('Techs');
    S.read('Techs');
    clock.now = () => real() + S.MEMO_MS + 1000;
    try { S.read('Techs'); } finally { clock.now = real; }
  }));
  assert.strictEqual(c.whole.Techs, 2);
});

// --- the Devices import review (review-quality.md B1) ---------------------------------------------------

// n devices Google Admin lists (in the nightly copy) that the record does not hold, each naming a person, an
// Asset ID that is a station number, or nobody: fake data only.
function importFile(app, n) {
  const people = app.rows('People').filter((p) => p.role === 'student' && p.school === 'NPS' && p.suspended !== 'yes');
  const L = app.book.tab('GAdmin_Copy');
  const lines = ['Service Tag,Model,School,Role,Room,Warranty End,Email'];
  for (let i = 0; i < n; i++) {
    const serial = 'ZH' + String(1000 + i);
    const rec = { serial, model: 'Chromebook', status: 'ACTIVE', orgUnit: '/NPS/Students/2030', copied: '2026-01-01' };
    if (i % 3 === 0) rec.annotatedUser = people[i % people.length].email;
    else if (i % 3 === 1) rec.annotatedUser = people[i % people.length].firstName + ' ' + people[i % people.length].lastName + ' (7)';
    else rec.assetId = 'S' + (200 + i);
    L.push(app.ctx.Schema.toRow('GAdmin_Copy', rec));
    lines.push(serial + ',Chromebook,NPS,,,,');
  }
  return lines.join('\n');
}

function logicalReads(app, fn) {
  const S = app.ctx.Store, orig = S.read, calls = {};
  S.read = function (tab) { calls[tab] = (calls[tab] || 0) + 1; return orig.call(S, tab); };
  try { return { calls, result: fn() }; } finally { S.read = orig; }
}

test('a Devices import review builds what Google Admin holds from one read of the copy, the user list and the technicians, however many rows it has', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const small = logicalReads(app, () => app.call('previewImport', importFile(app, 10), 'devices', {}));
  const big = logicalReads(app, () => app.call('previewImport', importFile(app, 120), 'devices', {}));
  assert.ok(small.result.value && big.result.value, small.result.error || big.result.error);
  assert.strictEqual(big.result.value.rows.filter((r) => r.google).length, 120, 'every row shows what Google Admin holds');
  ['GAdmin_Copy', 'People', 'Techs', 'Devices'].forEach((tab) => {
    assert.ok(big.calls[tab] <= 2, tab + ' was read ' + big.calls[tab] + ' times for 120 rows');
    assert.strictEqual(big.calls[tab], small.calls[tab], tab + ' is read the same number of times for 10 rows and for 120');
  });
});

test('the review shows each row what googleHolds says for that serial: the user, Asset ID, OU and the pre-filled choice', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const text = importFile(app, 30);
  const rows = app.call('previewImport', text, 'devices', {}).value.rows;
  rows.forEach((r) => {
    const h = app.call('googleHolds', r.serial).value; // the page's own read of one serial (the live record, here the same as the copy)
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.google)).suggest, h.suggest, r.serial);
    assert.strictEqual(r.google.user, h.user, r.serial);
    assert.strictEqual(r.google.assetId, h.assetId, r.serial);
  });
  assert.ok(rows.some((r) => r.google.suggest.kind === 'assigned') && rows.some((r) => r.google.suggest.kind === 'numbered'));
});

// --- deleting many rows (review-architecture.md M10) ----------------------------------------------------

function usageRow(app, i, date) {
  return app.ctx.Schema.toRow('Usage', { serial: 'ZU' + String(i).padStart(4, '0'), date, user: 'astella@nssk12.org', minutes: '30', copied: '2026-01-01' });
}

test('deleteWhere sends one request for a run of neighbouring rows, one for each gap', () => {
  const app = makeApp({ as: TECH });
  const U = app.book.tab('Usage');
  // rows 2 to 301: the oldest 200 first, then 100 newer
  for (let i = 0; i < 300; i++) U.push(usageRow(app, i, i < 200 ? '2025-01-01' : '2026-01-01'));
  const before = app.book.requestsSent || 0;
  const n = app.ctx.Store.deleteWhere('Usage', (r) => r.date === '2025-01-01');
  assert.strictEqual(n, 200);
  assert.strictEqual(app.book.requestsSent - before, 1, 'one deleteDimension for rows 2 to 201');
  assert.strictEqual(app.rows('Usage').length, 100);
  assert.ok(app.rows('Usage').every((r) => r.date === '2026-01-01'));
});

test('deleteWhere with scattered rows deletes exactly those rows, highest first', () => {
  const app = makeApp({ as: TECH });
  const U = app.book.tab('Usage');
  for (let i = 0; i < 20; i++) U.push(usageRow(app, i, [3, 4, 5, 9, 12, 13].includes(i) ? 'gone' : 'kept'));
  const before = app.book.requestsSent || 0;
  const n = app.ctx.Store.deleteWhere('Usage', (r) => r.date === 'gone');
  assert.strictEqual(n, 6);
  assert.strictEqual(app.book.requestsSent - before, 3, 'three runs: 3-5, 9, 12-13');
  const left = app.rows('Usage');
  assert.strictEqual(left.length, 14);
  assert.ok(left.every((r) => r.date === 'kept'));
  assert.deepStrictEqual(left.map((r) => r.serial.slice(2)).slice(0, 6), ['0000', '0001', '0002', '0006', '0007', '0008']);
});

test('deleteWhere with nothing to delete sends nothing', () => {
  const app = makeApp({ as: TECH });
  const before = app.book.batchUpdates;
  assert.strictEqual(app.ctx.Store.deleteWhere('Usage', () => false), 0);
  assert.strictEqual(app.book.batchUpdates, before);
});
