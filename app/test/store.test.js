// The Sheet layer: tabs from the schema, hard locks, one atomic write per action.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const TECH = 'astella@nssk12.org';

test('setup creates every schema tab with its header, except the two Log summaries, which the job makes when the Log is long enough', () => {
  const app = makeApp({ as: TECH });
  const later = Object.values(app.ctx.LogIndex.TABS);
  for (const [tab, header] of Object.entries(app.ctx.Schema.tabs)) {
    if (later.includes(tab)) { assert.strictEqual(app.book.tab(tab), null, tab + ' is not made yet'); continue; }
    assert.deepStrictEqual(app.book.tab(tab)[0], [...header], tab);
  }
});

test('every tab is hard-locked: not warning-only, no editors but the owner, no domain editing', () => {
  const app = makeApp({ as: TECH });
  for (const sh of app.book.getSheets()) {
    const ps = sh.getProtections();
    assert.strictEqual(ps.length, 1, sh.getName());
    assert.strictEqual(ps[0].isWarningOnly(), false);
    assert.deepStrictEqual(ps[0].getEditors().map((u) => u.getEmail()), [app.gas.state.owner]);
    assert.strictEqual(ps[0].canDomainEdit(), false);
  }
});

test('running setup again adds no second protection', () => {
  const app = makeApp({ as: 'gti-tool@nssk12.org' });
  app.call('setupSheet');
  app.book.getSheets().forEach((sh) => assert.strictEqual(sh.getProtections().length, 1));
});

test('header drift is refused, not silently read', () => {
  const app = makeApp({ as: TECH });
  app.book.tab('Devices')[0][1] = 'Building';
  assert.match(app.call('lookup', 'FXVM0SD').error, /Devices tab header does not match/);
});

test('one action = one batchUpdate for the record change and its Log row, then one per GAdmin device', () => {
  const app = makeApp({ as: TECH });
  const before = app.book.batchUpdates;
  app.book.failNextBatch = true; // the record write fails: nothing is written, GAdmin is never asked
  assert.match(app.call('setDeviceNotes', 'fxvm0sd', 'Cracked hinge').error, /Something went wrong/);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'FXVM0SD').notes, '');
  assert.strictEqual(app.rows('Log').length, 0);
  assert.strictEqual(app.ctx.Services.gadmin().getDevice('FXVM0SD').notes, undefined);
  const mid = app.book.batchUpdates;
  const r = app.call('setDeviceNotes', 'fxvm0sd', 'Cracked hinge, still works');
  assert.ok(r.value && r.value.txId, r.error);
  assert.strictEqual(app.book.batchUpdates - mid, 2); // record + Record row, then the GAdmin rows
  assert.ok(mid > before);
  const dev = app.rows('Devices').find((d) => d.serial === 'FXVM0SD');
  assert.strictEqual(dev.notes, 'Cracked hinge, still works');
  const log = app.rows('Log').filter((l) => l.txId === r.value.txId);
  const rec = log.filter((l) => l.system === 'Record');
  assert.deepStrictEqual(rec.map((l) => [l.tech, l.serial, l.field, l.old, l['new']]),
    [[TECH, 'FXVM0SD', 'notes', '', 'Cracked hinge, still works']]);
  assert.ok(log.some((l) => l.system === 'GAdmin' && l.field === 'notes' && l.result === 'done'));
});

test('no change, no write', () => {
  const app = makeApp({ as: TECH });
  app.call('setDeviceNotes', 'FXVM0SD', 'x');
  const before = app.book.batchUpdates;
  assert.strictEqual(app.call('setDeviceNotes', 'FXVM0SD', 'x').value.txId, null);
  assert.strictEqual(app.book.batchUpdates, before);
});

test('a failed write changes nothing: not the record, not the Log', () => {
  const app = makeApp({ as: TECH });
  const logBefore = app.rows('Log').length;
  app.book.failNextBatch = true;
  const r = app.call('setDeviceNotes', 'FXVM0SD', 'should not land');
  assert.match(r.error, /^Something went wrong \(ref [a-p]{8}\)\.$/);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'FXVM0SD').notes, '');
  assert.strictEqual(app.rows('Log').length, logBefore);
  assert.match(app.rows('Debug_Log').pop().message, /^ref [a-p]{8}: Error: fake Sheets: injected failure$/);
});

test('a batch is all or nothing inside the fake too', () => {
  const app = makeApp({ as: TECH });
  const devId = app.book.getSheetByName('Devices').getSheetId();
  const n = app.book.tab('Devices').length;
  assert.throws(() => app.ctx.Sheets.Spreadsheets.batchUpdate({ requests: [
    { appendCells: { sheetId: devId, rows: [{ values: [{ userEnteredValue: { stringValue: 'FXNEW01' } }] }], fields: 'userEnteredValue' } },
    { appendCells: { sheetId: 424242, rows: [], fields: 'userEnteredValue' } }
  ] }, app.book.getId()));
  assert.strictEqual(app.book.tab('Devices').length, n);
});

test('a second writer is refused politely while the lock is held', () => {
  const app = makeApp({ as: TECH });
  const other = app.ctx.LockService.getScriptLock();
  assert.ok(other.tryLock(10000));
  assert.match(app.call('setDeviceNotes', 'FXVM0SD', 'y').error, /^Busy/);
  other.releaseLock();
  assert.ok(app.call('setDeviceNotes', 'FXVM0SD', 'y').value);
});

test('unknown serial is a plain message, and text keeps leading zeros', () => {
  const app = makeApp({ as: TECH });
  assert.match(app.call('setDeviceNotes', 'FXNOPE00', 'z').error, /^No device with that serial in inventory\.$/);
  app.call('setDeviceNotes', 'FXVM0SD', '007');
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'FXVM0SD').notes, '007');
});

test('setupSheet makes the archive and imports (with its imported folder) folders next to the master record, once; the exports folders live outside it (rule 78)', () => {
  const app = makeApp({ seed: false });
  app.as(app.gas.state.owner);
  const docs = app.gas.state.drive.root.getFoldersByName('Docs').next();
  assert.ok(app.call('setupSheet').value);
  assert.ok(app.call('setupSheet').value);
  assert.ok(!docs.getFoldersByName('tech-inventory-exports').hasNext(), 'no exports folder next to the master record');
  for (const n of ['tech-inventory-archives', 'tech-inventory-imports']) {
    const it = docs.getFoldersByName(n);
    assert.ok(it.hasNext(), n + ' exists');
    it.next();
    assert.ok(!it.hasNext(), n + ' is not duplicated by a second setup');
  }
  // T54: the imported folder, inside the imports folder, where a file goes after its import
  const inside = docs.getFoldersByName('tech-inventory-imports').next().getFoldersByName('imported');
  assert.ok(inside.hasNext(), 'imported/ exists inside tech-inventory-imports');
  inside.next();
  assert.ok(!inside.hasNext(), 'and is not duplicated by a second setup');
});

test('setupSheet adds FIRST_ADMIN as the first admin, logged', () => {
  const app = makeApp({ seed: false, props: { FIRST_ADMIN: 'twolff@nssk12.org' } });
  app.as(app.gas.state.owner);
  assert.ok(app.call('setupSheet').value);
  assert.deepStrictEqual(app.rows('Techs').map((t) => [t.email, t.role]), [['twolff@nssk12.org', 'admin']]);
  assert.strictEqual(app.rows('Log')[0].action, 'Add technician');
});
