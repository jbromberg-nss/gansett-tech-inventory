// Management → Archive (T14 round 37, T09, T42): an archive is a copy of the WHOLE
// master record (every tab, the Log with all its years). Scheduled copies (daily,
// weekly, monthly), a year-end copy on Aug 1, and copies around a bulk action.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

const plain = (x) => JSON.parse(JSON.stringify(x));
function at(app, iso) { app.ctx.now_ = () => new Date(iso); }
function names(folder) { const out = []; const it = folder.getFiles(); while (it.hasNext()) out.push(it.next().getName()); return out.sort(); }
function folderOf(app, name) { return app.gas.state.drive.root.getFoldersByName('Docs').next().getFoldersByName(name).next(); }
function bookNamed(app, name) { return app.gas.books[Object.values(app.gas.state.drive.files).find((f) => f.name === name).id]; }
const OFF = { daily: false, weekly: false, monthly: false, yearly: false, before: false, after: false };

test('defaults: weekly ticked, the rest off; a batch is copied before and after; the folder sits beside imports and exports', () => {
  const app = makeApp({ as: ADMIN });
  const st = app.call('archiveState').value;
  assert.strictEqual(st.folder, 'tech-inventory-archives');
  assert.deepStrictEqual([st.daily, st.weekly, st.monthly, st.yearly, st.day, st.monthDay, st.keep], [false, true, false, false, 'Sun', '1', 8]);
  assert.deepStrictEqual([st.before, st.after, st.batchKeep], [true, true, 10]);
  assert.deepStrictEqual(plain(st.copies), []);
  assert.deepStrictEqual(plain(app.call('archiveState').value.defaults), plain(app.ctx.Archive.DEFAULTS));
});

test('Archive now: a copy of every tab in the folder next to the Sheet; keep the newest N; logged', () => {
  const app = makeApp({ as: ADMIN });
  assert.match(app.call('saveArchive', { folder: '' }).error, /folder a name/);
  const st = app.call('saveArchive', { weekly: true, day: 'Mon', keep: 2, folder: 'Inventory archive' }).value;
  assert.deepStrictEqual([st.weekly, st.day, st.keep, st.folder, st.copies], [true, 'Mon', 2, 'Inventory archive', []]);
  ['2026-12-14T15:04:00', '2026-12-15T15:05:00', '2026-12-16T15:06:00'].forEach((t) => { at(app, t); assert.ok(app.call('archiveNow').value.ok); });
  const folder = folderOf(app, 'Inventory archive');
  assert.deepStrictEqual(names(folder), ['Inventory 2026-12-15 1505', 'Inventory 2026-12-16 1506'], 'the oldest went to the trash');
  const copy = bookNamed(app, 'Inventory 2026-12-16 1506');
  assert.strictEqual(copy.tab('Devices').length, app.gas.book.tab('Devices').length, 'every row copied');
  assert.ok(copy.tab('Deleted_Devices'), 'deleted devices are a tab of the copy');
  assert.deepStrictEqual(app.call('archiveState').value.copies, ['Inventory 2026-12-16 1506', 'Inventory 2026-12-15 1505']);
  const log = app.rows('Log').filter((r) => r.field === 'archive');
  assert.strictEqual(log.length, 3);
  assert.deepStrictEqual([log[2].old, log[2]['new']], ['trashed Inventory 2026-12-14 1504', 'Inventory archive/Inventory 2026-12-16 1506']);
  assert.match(makeApp({ as: TECH }).call('archiveNow').error, /admin/i);
});

test('every school year stays in the Log tab, and a copy carries all of it; nothing moves out', () => {
  const app = makeApp({ as: ADMIN });
  const row = (when, i) => ({ tab: 'Log', record: { txId: 'tx-' + i, when, tech: ADMIN, action: 'Test', serial: 'S' + i, person: '', system: 'Record', field: 'room', old: '', 'new': 'R' + i, result: 'done' } });
  app.ctx.Store.commit({ appends: [row('2023-10-03T10:00:00Z', 1), row('2025-03-03T10:00:00Z', 2), row('2026-09-03T10:00:00Z', 3)] });
  app.call('saveArchive', { weekly: true, folder: 'Backups' });
  at(app, '2026-09-04T02:00:00');
  assert.strictEqual(app.ctx.Archive.nightly().error, undefined);
  assert.deepStrictEqual(app.rows('Log').filter((x) => x.action === 'Test').map((x) => x.txId), ['tx-1', 'tx-2', 'tx-3'], 'the live Log keeps every year');
  const copy = Object.values(app.gas.state.drive.files).find((f) => /^Inventory 2026-09-04/.test(f.name));
  const log = app.gas.books[copy.id].tab('Log');
  assert.strictEqual(log.filter((r) => /^tx-[123]$/.test(r[0])).length, 3, 'the copy has all three years');
  assert.strictEqual(Object.values(app.gas.state.drive.files).filter((f) => /^Log \d{4}-\d\d$/.test(f.name)).length, 0, 'no Log-only files');
  const page = app.call('logList', 100).value;
  assert.strictEqual(page.years, undefined, 'the Log page has no year picker');
  assert.ok(page.rows.length > 0);
});

test('scheduled copies: each ticked box has its rule; a missed one catches up; never twice a day', () => {
  const app = makeApp({ as: ADMIN });
  const A = app.ctx.Archive;
  app.call('saveArchive', Object.assign({}, OFF, { weekly: true, day: 'Wed', keep: 0, folder: 'Backups' }));
  const s = A.settings();
  assert.ok(A.due(s, new Date('2026-12-16T02:00:00')), 'never copied: due at once');
  at(app, '2026-12-16T02:00:00');
  A.nightly();
  assert.ok(app.ctx.Settings.get('ARCHIVE_LAST'));
  assert.ok(!A.due(s, new Date('2026-12-16T23:00:00')), 'not twice a day');
  assert.ok(!A.due(s, new Date('2026-12-21T02:00:00')), 'Monday: not the day');
  assert.ok(A.due(s, new Date('2026-12-23T02:00:00')), 'next Wednesday');
  assert.ok(A.due(s, new Date('2026-12-24T02:00:00')), 'a missed Wednesday catches up');
  const m = Object.assign({}, s, { weekly: false, monthly: true, monthDay: '1' });
  assert.ok(!A.due(m, new Date('2026-12-20T02:00:00')));
  assert.ok(A.due(m, new Date('2027-01-01T02:00:00')));
  const d = Object.assign({}, s, { weekly: false, daily: true });
  assert.ok(A.due(d, new Date('2026-12-17T02:00:00')), 'daily: the next night');
  assert.ok(!A.due(Object.assign({}, s, OFF), new Date('2027-01-01T02:00:00')), 'nothing ticked: no schedule');
});

test('year-end copy: Aug 1 to Aug 14, once, named for the school year that ended, never trashed', () => {
  const app = makeApp({ as: ADMIN });
  const A = app.ctx.Archive;
  app.call('saveArchive', Object.assign({}, OFF, { yearly: true, keep: 1, folder: 'Backups' }));
  const s = A.settings();
  at(app, '2026-07-31T02:00:00');
  assert.ok(!A.yearDue(s, new Date('2026-07-31T02:00:00')), 'not before Aug 1');
  assert.deepStrictEqual(plain(A.nightly()), {});
  at(app, '2026-08-01T02:00:00');
  const r = A.nightly();
  assert.strictEqual(r.error, undefined, JSON.stringify(r));
  assert.strictEqual(r.year.name, 'Inventory 2025-26');
  assert.ok(bookNamed(app, 'Inventory 2025-26').tab('Devices').length > 1, 'a copy of the whole record');
  assert.ok(!A.yearDue(s, new Date('2026-08-02T02:00:00')), 'once');
  // Later scheduled copies never push it out, whatever "Scheduled copies kept" says.
  app.call('saveArchive', { weekly: true, yearly: true, keep: 1 });
  ['2026-09-06T02:00:00', '2026-09-13T02:00:00', '2026-09-20T02:00:00'].forEach((t) => { at(app, t); A.nightly(); });
  const f = folderOf(app, 'Backups');
  assert.ok(names(f).includes('Inventory 2025-26'), 'the year-end copy stays');
  assert.strictEqual(names(f).filter((n) => /^Inventory \d{4}-\d\d-\d\d \d{4}$/.test(n)).length, 1, 'scheduled copies keep the newest 1');
  assert.deepStrictEqual(plain(app.call('archiveState').value.yearCopies), ['Inventory 2025-26']);
  // A missed night catches up until Aug 14; not after; not unticked.
  const app2 = makeApp({ as: ADMIN });
  app2.call('saveArchive', Object.assign({}, OFF, { yearly: true, folder: 'Backups' }));
  const B = app2.ctx.Archive;
  assert.ok(B.yearDue(B.settings(), new Date('2027-08-14T02:00:00')));
  assert.ok(!B.yearDue(B.settings(), new Date('2027-08-15T02:00:00')));
  assert.ok(!B.yearDue(Object.assign({}, B.settings(), { yearly: false }), new Date('2027-08-01T02:00:00')));
});

test('settings (T14): nonsense is refused whole; a preview names what goes to the trash; one readable Log line per change', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveArchive', Object.assign({}, OFF, { weekly: true, day: 'Mon', keep: 0, batchKeep: 0, before: true, folder: 'Inventory archive' }));
  const before = JSON.stringify(plain(app.call('archiveState').value));
  [[{ keep: -1 }, /Copies kept is a whole number from 0/], [{ keep: 'lots' }, /Copies kept/], [{ keep: 400 }, /to 365/],
    [{ batchKeep: 366 }, /Bulk copies kept/], [{ day: 'Funday' }, /Sun to Sat/], [{ monthDay: 31 }, /1 to 28/]].forEach(([s, re]) => {
    assert.match(app.call('saveArchive', s).error, re, JSON.stringify(s));
    assert.match(app.call('previewArchive', s).error, re);
  });
  assert.match(app.call('saveArchive', { folder: '', weekly: true }).error, /folder a name/);
  assert.strictEqual(JSON.stringify(plain(app.call('archiveState').value)), before, 'nothing saved');
  assert.strictEqual(app.call('saveArchive', { monthly: true }).value.monthDay, '1', 'monthly starts on the 1st; a left-out field keeps its value');
  assert.strictEqual(app.call('archiveState').value.folder, 'Inventory archive');

  ['2026-12-14T15:04:00', '2026-12-15T15:05:00', '2026-12-16T15:06:00'].forEach((t) => { at(app, t); app.call('archiveNow'); });
  const p = app.call('previewArchive', { keep: 1, yearly: true }).value;
  assert.deepStrictEqual(plain(p.changes), [
    { field: 'Copies on a schedule', old: 'every week on Mon, every month on day 1', 'new': 'every week on Mon, every month on day 1, every Aug 1 (the school year that ended)' },
    { field: 'Scheduled copies kept', old: 'all', 'new': 'the newest 1' }]);
  assert.deepStrictEqual(plain(p.trashCopies), ['Inventory 2026-12-15 1505', 'Inventory 2026-12-14 1504']);
  assert.deepStrictEqual(plain(p.trashBatch), []);
  assert.strictEqual(app.rows('Log').filter((r) => r.field === 'archive setting' && /newest 1/.test(r['new'])).length, 0, 'a preview writes nothing');

  app.call('saveArchive', { keep: 1, before: false });
  const rows = app.rows('Log').filter((r) => r.action === 'Archive settings').slice(-2);
  assert.deepStrictEqual(rows.map((r) => r['new']), ['Scheduled copies kept: the newest 1', 'Copy before a bulk action: no']);
  assert.strictEqual(new Set(rows.map((r) => r.txId)).size, 1, 'one transaction');
  assert.strictEqual(plain(app.call('previewArchive', { keep: 1 }).value.changes).length, 0, 'nothing to change');
});

test('a bulk action is copied before and after; the oldest bulk copies go to the trash; no copy for a no-op', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveArchive', { batchKeep: 3 });
  at(app, '2026-12-15T10:00:00');
  const devs = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person).slice(0, 2);
  const text = devs.map((d) => d.serial).join(', ');
  const r = app.call('runBulk', 'unassign', '', text).value;
  assert.ok(r.ok, r.message);
  assert.deepStrictEqual(plain(r.copies.map((c) => [c.kind, c.name])), [
    ['before', 'Inventory 2026-12-15 1000 before Bulk: Unassign'], ['after', 'Inventory 2026-12-15 1000 after Bulk: Unassign']]);
  const f = folderOf(app, 'tech-inventory-archives');
  assert.deepStrictEqual(names(f), ['Inventory 2026-12-15 1000 after Bulk: Unassign', 'Inventory 2026-12-15 1000 before Bulk: Unassign']);
  const before = bookNamed(app, 'Inventory 2026-12-15 1000 before Bulk: Unassign');
  const after = bookNamed(app, 'Inventory 2026-12-15 1000 after Bulk: Unassign');
  const person = (book, serial) => { const t = book.tab('Devices'); const h = t[0]; const row = t.find((x) => x[0] === serial); return row[h.indexOf('Person')]; };
  assert.ok(person(before, devs[0].serial), 'the copy before still has the user');
  assert.strictEqual(person(after, devs[0].serial), '', 'the copy after does not');
  assert.ok(app.rows('Log').some((x) => x.field === 'archive' && /before Bulk: Unassign$/.test(x['new'])), 'each copy is logged');

  // Nothing to change: no copy at all, and nothing new in the folder.
  const again = app.call('runBulk', 'unassign', '', text).value;
  assert.strictEqual(again.ok, false);
  assert.strictEqual(again.copies, undefined);
  assert.strictEqual(names(f).length, 2);
  // Only the newest 3 bulk copies stay.
  at(app, '2026-12-15T11:00:00');
  const more = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person)[0];
  assert.ok(app.call('runBulk', 'room', '999', more.serial).value.ok);
  assert.strictEqual(names(f).length, 3, 'two new copies made, the oldest trashed');
  assert.ok(names(f).filter((n) => /^Inventory 2026-12-15 1100 /.test(n)).length === 2, 'the newest pair stays');
  assert.strictEqual(app.call('archiveState').value.copies.length, 3);
});

test('a bulk Delete is copied before and after: the copy before still has the devices, the copy after has them in Deleted_Devices', () => {
  const app = makeApp({ as: ADMIN });
  at(app, '2026-12-15T12:00:00');
  const spares = app.rows('Devices').filter((d) => d.role === 'spare').slice(0, 2);
  const text = spares.map((d) => d.serial).join(', ');
  const r = app.call('runBulk', 'delete', 'e-waste pickup', text).value;
  assert.ok(r.ok, r.message);
  assert.deepStrictEqual(plain(r.copies.map((c) => [c.kind, c.name])), [
    ['before', 'Inventory 2026-12-15 1200 before Bulk: Delete'], ['after', 'Inventory 2026-12-15 1200 after Bulk: Delete']]);
  const has = (book, tab, serial) => book.tab(tab).some((row, i) => i > 0 && row[0] === serial);
  const before = bookNamed(app, 'Inventory 2026-12-15 1200 before Bulk: Delete');
  const after = bookNamed(app, 'Inventory 2026-12-15 1200 after Bulk: Delete');
  spares.forEach((s) => {
    assert.ok(has(before, 'Devices', s.serial) && !has(before, 'Deleted_Devices', s.serial), 'the copy before still has it in inventory');
    assert.ok(!has(after, 'Devices', s.serial) && has(after, 'Deleted_Devices', s.serial), 'the copy after has it in Deleted_Devices');
  });
});

test('bulk copies follow the two settings; a copy that fails never stops the batch', () => {
  const app = makeApp({ as: ADMIN });
  at(app, '2026-12-15T10:00:00');
  const [a, b, c] = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person);
  app.call('saveArchive', { before: true, after: false });
  assert.deepStrictEqual(plain(app.call('runBulk', 'room', '201', a.serial).value.copies.map((x) => x.kind)), ['before']);
  app.call('saveArchive', { before: false, after: true });
  assert.deepStrictEqual(plain(app.call('runBulk', 'room', '202', b.serial).value.copies.map((x) => x.kind)), ['after']);
  app.call('saveArchive', { before: false, after: false });
  assert.strictEqual(app.call('runBulk', 'room', '203', c.serial).value.copies, undefined, 'both off: no copies');
  app.call('saveArchive', { before: true, after: true });
  app.ctx.Archive.make_ = () => { throw new Error('Drive is down'); };
  const r = app.call('runBulk', 'room', '204', a.serial).value;
  assert.ok(r.ok, 'the batch still ran');
  assert.deepStrictEqual(plain(r.copies.map((x) => [x.kind, x.error])), [['before', 'Drive is down'], ['after', 'Drive is down']]);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === a.serial).room, '204');
  // Writing the record to Google Admin changes no record row: no copies.
  assert.strictEqual((app.call('runBulk', 'gadmin', '', a.serial).value || {}).copies, undefined);
});

test('rollover and import are bulk actions too', () => {
  const app = makeApp({ as: ADMIN });
  at(app, '2026-12-15T10:00:00');
  const people = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && people[x.person] && people[x.person].role === 'student' && people[x.person].school === 'NPS');
  const p = app.ctx.Store.read('People').find((x) => x.email === d.person);
  app.ctx.Store.commit({ updates: [{ tab: 'People', row: p._row, record: Object.assign({}, p, { school: 'NHS' }) }] });
  const r = app.call('runRollover').value;
  assert.ok(r.ok, r.message);
  assert.deepStrictEqual(plain(r.copies.map((c) => c.kind)), ['before', 'after']);
  assert.match(r.copies[0].name, / before Rollover$/);
  const i = app.call('importDevices', 'Serial,Model,School,Role\nARCHIMP001,Dell 3120,NPS,spare').value;
  assert.ok(i.ok, i.message);
  assert.match(i.copies[0].name, / before Import$/);
});

test('a selection run in parts is copied once before its first part and once after its last, not around every part', () => {
  const app = makeApp({ as: ADMIN });
  at(app, '2026-12-16T09:00:00');
  const serials = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned').map((d) => d.serial).slice(0, 9);
  const kinds = (r) => (r.copies || []).map((c) => c.kind);
  const run = (list, part, of) => app.call('runBulk', 'room', '301', list.join('\n'), { part: part, of: of }).value;
  assert.deepStrictEqual(kinds(run(serials.slice(0, 3), 1, 3)), ['before']);
  assert.deepStrictEqual(kinds(run(serials.slice(3, 6), 2, 3)), []);
  assert.deepStrictEqual(kinds(run(serials.slice(6), 3, 3)), ['after']);
  assert.strictEqual(names(folderOf(app, 'tech-inventory-archives')).length, 2);
  // A run that is not a part of a series still gets both, as before.
  assert.deepStrictEqual(kinds(app.call('runBulk', 'room', '302', serials[0]).value), ['before', 'after']);
});
