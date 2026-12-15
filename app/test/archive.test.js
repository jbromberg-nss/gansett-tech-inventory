// Management → Archive (T14 round 37, T09; T06 limits): copies of the master
// record in a subfolder next to it, on a schedule, and each past school year's
// Log moved to its own sheet from Aug 1.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

const plain = (x) => JSON.parse(JSON.stringify(x));
function at(app, iso) { app.ctx.now_ = () => new Date(iso); }
function names(folder) { const out = []; const it = folder.getFiles(); while (it.hasNext()) out.push(it.next().getName()); return out.sort(); }

test('Archive now: a copy of every tab in a subfolder next to the Sheet; keep the newest N; logged', () => {
  const app = makeApp({ as: ADMIN });
  assert.strictEqual(app.call('archiveState').value.folder, 'tech-inventory-archive', 'the default name, beside tech-inventory-imports and -exports');
  assert.strictEqual(app.call('archiveState').value.on, false, 'off until switched on');
  assert.match(app.call('saveArchive', { on: true, folder: '' }).error, /subfolder a name/);
  const st = app.call('saveArchive', { on: true, every: 'week', day: 'Mon', keep: 2, logKeep: 0, folder: 'Inventory archive' }).value;
  assert.deepStrictEqual([st.on, st.every, st.day, st.keep, st.folder, st.copies], [true, 'week', 'Mon', 2, 'Inventory archive', []]);
  const times = ['2026-12-14T15:04:00', '2026-12-15T15:05:00', '2026-12-16T15:06:00'];
  times.forEach((t) => { at(app, t); assert.ok(app.call('archiveNow').value.ok); });
  const docs = app.gas.state.drive.root.getFoldersByName('Docs').next();
  const folder = docs.getFoldersByName('Inventory archive').next();
  assert.deepStrictEqual(names(folder), ['Inventory 2026-12-15 1505', 'Inventory 2026-12-16 1506'], 'the oldest went to the trash');
  const copy = app.gas.books[Object.values(app.gas.state.drive.files).find((f) => f.name === 'Inventory 2026-12-16 1506').id];
  assert.strictEqual(copy.tab('Devices').length, app.gas.book.tab('Devices').length, 'every row copied');
  assert.deepStrictEqual(app.call('archiveState').value.copies, ['Inventory 2026-12-16 1506', 'Inventory 2026-12-15 1505']);
  const log = app.rows('Log').filter((r) => r.field === 'archive');
  assert.strictEqual(log.length, 3);
  assert.deepStrictEqual([log[2].old, log[2]['new']], ['trashed Inventory 2026-12-14 1504', 'Inventory archive/Inventory 2026-12-16 1506']);
  assert.match(makeApp({ as: TECH }).call('archiveNow').error, /admin/i);
});

test('scheduled copies: weekly on the chosen day, a missed week catches up, never twice a day', () => {
  const app = makeApp({ as: ADMIN });
  const A = app.ctx.Archive;
  app.call('saveArchive', { on: true, every: 'week', day: 'Wed', keep: 0, folder: 'Backups' });
  const s = A.settings();
  assert.ok(A.due(s, new Date('2026-12-16T02:00:00')), 'never archived: due at once');
  at(app, '2026-12-16T02:00:00');
  app.ctx.Archive.nightly();
  assert.ok(app.ctx.Settings.get('ARCHIVE_LAST'));
  assert.ok(!A.due(s, new Date('2026-12-16T23:00:00')), 'not twice a day');
  assert.ok(!A.due(s, new Date('2026-12-21T02:00:00')), 'Monday: not the day');
  assert.ok(A.due(s, new Date('2026-12-23T02:00:00')), 'next Wednesday');
  assert.ok(A.due(s, new Date('2026-12-24T02:00:00')), 'a missed Wednesday catches up');
  const m = Object.assign({}, s, { every: 'month', day: '1' });
  assert.ok(!A.due(m, new Date('2026-12-20T02:00:00')));
  assert.ok(A.due(m, new Date('2027-01-01T02:00:00')));
  assert.ok(!A.due(Object.assign({}, s, { on: false }), new Date('2027-01-01T02:00:00')), 'off');
});

test('Log files: from Aug 1 the past school year moves to "Log 2025-26", in chunks; counts first; old files trashed', () => {
  const app = makeApp({ as: ADMIN });
  const S = app.ctx.Store;
  const row = (when, i) => ({ tab: 'Log', record: { txId: 'tx-' + i, when, tech: ADMIN, action: 'Test', serial: 'S' + i, person: '', system: 'Record', field: 'room', old: '', 'new': 'R' + i, result: 'done' } });
  assert.strictEqual(app.rows('Log').length, 0, 'an empty Log to start');
  const old = [];
  for (let i = 0; i < 12; i++) old.push(row('2025-0' + (8 + (i % 2)) + '-1' + (i % 10) + 'T10:00:00Z', i));   // 2025-26
  for (let i = 12; i < 15; i++) old.push(row('2026-07-2' + (i - 12) + 'T10:00:00Z', i));                  // 2025-26
  for (let i = 15; i < 18; i++) old.push(row('2026-08-0' + (i - 13) + 'T10:00:00Z', i));                  // 2026-27
  S.commit({ appends: old });
  app.call('saveArchive', { on: false, logKeep: 0, folder: 'Archive' });
  app.ctx.Archive.CHUNK = 4;
  at(app, '2026-07-31T12:00:00');
  assert.deepStrictEqual(plain(app.ctx.Archive.moveLog(Date.now())), { moved: 0 }, 'not before Aug 1');
  at(app, '2026-08-02T03:00:00');
  const r = app.ctx.Archive.nightly();
  assert.strictEqual(r.error, undefined, JSON.stringify(r));
  assert.deepStrictEqual(plain(r.log), { moved: 0 });
  const file = Object.values(app.gas.state.drive.files).find((f) => f.name === 'Log 2025-26');
  const book = app.gas.books[file.id];
  assert.strictEqual(book.tab('Log').length, 16, 'header + 15 rows');
  assert.deepStrictEqual(book.tab('Log')[0], plain(app.ctx.Schema.tabs.Log));
  const left = app.rows('Log');
  assert.deepStrictEqual(left.slice(0, 3).map((x) => x.txId), ['tx-15', 'tx-16', 'tx-17'], 'this year stays');
  assert.match(left.find((x) => x.field === 'log archive')['new'], /^Archive\/Log 2025-26: 15 entries$/);
  assert.deepStrictEqual(app.call('archiveState').value.logs, ['Log 2025-26']);

  // The Log tab reaches the archived year, read-only, newest first (T15).
  app.as(TECH);
  const now = app.call('logList', 100, '').value;
  assert.deepStrictEqual(plain(now.years), ['Log 2025-26']);
  assert.strictEqual(now.year, '');
  const past = app.call('logList', 100, 'Log 2025-26').value;
  assert.strictEqual(past.year, 'Log 2025-26');
  assert.strictEqual(past.total, 15);
  assert.deepStrictEqual(past.rows.slice(0, 2).map((x) => x.txId), ['tx-14', 'tx-13']);
  assert.strictEqual(past.rows[0]['new'], 'R14');
  assert.match(app.call('logList', 100, 'Log 2019-20').error, /not in the archive folder/);
  assert.match(app.call('logList', 100, 'Inventory 2026-08-01 0300').error, /No such Log year/);
  app.as(ADMIN);

  // Keep 1 school year: Log 2025-26 stays through 2026-27 and goes to the trash in 2027-28
  app.call('saveArchive', { on: false, logKeep: 1, folder: 'Archive' });
  at(app, '2027-07-31T03:00:00');
  assert.deepStrictEqual(plain(app.ctx.Archive.pruneLogs()), []);
  at(app, '2027-08-01T03:00:00');
  assert.deepStrictEqual(plain(app.ctx.Archive.pruneLogs()), ['Log 2025-26']);
});

test('Log files: rows out of order stop the move; nothing is deleted; Status keeps the problem', () => {
  const app = makeApp({ as: ADMIN });
  const S = app.ctx.Store;
  const rec = (when, i) => ({ tab: 'Log', record: { txId: 'tx-' + i, when, tech: ADMIN, action: 'Test', serial: '', person: '', system: 'Record', field: 'x', old: '', 'new': '', result: 'done' } });
  S.commit({ appends: [rec('2026-03-01T10:00:00Z', 1), rec('2026-09-01T10:00:00Z', 2), rec('2026-03-02T10:00:00Z', 3)] });
  app.call('saveArchive', { on: false, folder: 'Archive' });
  at(app, '2026-09-02T03:00:00');
  const r = app.ctx.Archive.nightly();
  assert.match(r.error, /out of order/);
  assert.strictEqual(app.rows('Log').filter((x) => x.action === 'Test').length, 3);
  assert.match(app.call('archiveState').value.error, /out of order/);
});

test('settings (T14): nonsense is refused whole; a preview names what goes to the trash; one readable Log line per change', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveArchive', { on: false, every: 'week', day: 'Mon', keep: 0, logKeep: 0, folder: 'Inventory archive' });
  const before = JSON.stringify(plain(app.call('archiveState').value));
  [[{ keep: -1 }, /Copies kept is a whole number from 0/], [{ keep: 'lots' }, /Copies kept/], [{ keep: 400 }, /to 365/],
    [{ logKeep: 51 }, /Log file is kept/], [{ every: 'hourly' }, /every day, every week or every month/],
    [{ every: 'week', day: 'Funday' }, /Sun to Sat/], [{ every: 'month', day: 31 }, /1 to 28/]].forEach(([s, re]) => {
    assert.match(app.call('saveArchive', s).error, re, JSON.stringify(s));
    assert.match(app.call('previewArchive', s).error, re);
  });
  assert.strictEqual(JSON.stringify(plain(app.call('archiveState').value)), before, 'nothing saved');
  // Switching to monthly without a day starts on the 1st; a left-out field keeps its value.
  assert.strictEqual(app.call('saveArchive', { every: 'month' }).value.day, '1');
  assert.strictEqual(app.call('archiveState').value.folder, 'Inventory archive');

  ['2026-12-14T15:04:00', '2026-12-15T15:05:00', '2026-12-16T15:06:00'].forEach((t) => { at(app, t); app.call('archiveNow'); });
  const p = app.call('previewArchive', { keep: 1, logKeep: 2 }).value;
  assert.deepStrictEqual(plain(p.changes), [
    { field: 'Copies kept', old: 'all', 'new': 'the newest 1' },
    { field: 'Log files kept', old: 'all', 'new': '2 school years' }]);
  assert.deepStrictEqual(plain(p.trashCopies), ['Inventory 2026-12-15 1505', 'Inventory 2026-12-14 1504']);
  assert.strictEqual(app.rows('Log').filter((r) => r.field === 'archive setting' && r['new'] === 'Copies kept: the newest 1').length, 0, 'a preview writes nothing');

  app.call('saveArchive', { keep: 1, logKeep: 2 });
  const rows = app.rows('Log').filter((r) => r.action === 'Archive settings').slice(-2);
  assert.deepStrictEqual(rows.map((r) => r['new']), ['Copies kept: the newest 1', 'Log files kept: 2 school years']);
  assert.strictEqual(new Set(rows.map((r) => r.txId)).size, 1, 'one transaction');
  assert.strictEqual(plain(app.call('previewArchive', { keep: 1 }).value.changes).length, 0, 'nothing to change');
  assert.deepStrictEqual(plain(app.call('archiveState').value.defaults), { on: false, every: 'week', day: 'Sun', keep: 8, logKeep: 0, folder: 'tech-inventory-archive' });
});
