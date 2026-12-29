// T47: a deleted device keeps everything (record, owner, history, who deleted it and what
// Google Admin and PDQ last said), can be found from normal Search, and Undelete's Log
// entry says when, why and by whom.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin
const WHEN = '2026-12-09T15:00:00.000Z';

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  let clock = Date.parse(WHEN);
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').filter((d) => d.serial === s);
  return app;
}
const plain = (x) => JSON.parse(JSON.stringify(x));
// A Chromebook (in the GAdmin copy) and a Windows PC (in the PDQ copy), both assigned to a person.
function pick(app) {
  runCopies(app);
  const g = new Set(app.rows('GAdmin_Copy').map((x) => x.serial));
  const w = new Set(app.rows('PDQ_Copy').map((x) => x.serial));
  const mine = (d) => d.school === 'NPS' && d.person;
  return {
    cb: app.rows('Devices').find((d) => mine(d) && g.has(d.serial)),
    pc: app.rows('Devices').find((d) => d.school === 'NPS' && w.has(d.serial) && !g.has(d.serial)),
    none: app.rows('Devices').find((d) => d.school === 'NPS' && !g.has(d.serial) && !w.has(d.serial))
  };
}

// --- what Delete keeps ----------------------------------------------------------------

test('Delete copies the whole record except the user, room and number (T49), and notes who deleted it', () => {
  const app = fresh();
  const { cb } = pick(app);
  const before = plain(app.dev(cb.serial));
  const r = app.call('deleteDevice', cb.serial, 'lost: left on the bus').value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(app.dev(cb.serial), undefined);
  const row = app.gone(cb.serial)[0];
  Object.keys(before).forEach((k) => assert.strictEqual(row[k], ['person', 'room', 'number'].includes(k) ? '' : before[k], 'Deleted_Devices keeps ' + k));
  assert.deepStrictEqual([row.reason, row.txId, row.deletedBy], ['lost: left on the bus', r.txId, TECH]);
  assert.strictEqual(row.deleted, '2026-12-09T15:00:00.000Z');
  assert.ok(before.person, 'the device had an owner');
});

test('Delete saves what Google Admin last said (a Chromebook) or PDQ last said (a PC); neither: nothing', () => {
  const app = fresh();
  const { cb, pc, none } = pick(app);
  const g = app.rows('GAdmin_Copy').find((x) => x.serial === cb.serial);
  app.call('deleteDevice', cb.serial, 'broken', { warrantyOk: true });
  const k = app.gone(cb.serial)[0].lastKnown;
  assert.ok(k.startsWith('Last had: user ' + cb.person + ' | Google Admin: '), k);
  [['OU ' + g.orgUnit], ['status ' + g.status], ['model ' + g.model], ['last sync ' + String(g.lastSync).slice(0, 10)]]
    .forEach(([s]) => assert.ok(k.indexOf(s) >= 0, s + ' in ' + k));
  if (g.latestUser) assert.ok(k.indexOf('last user ' + g.latestUser) >= 0, k);
  if (g.wifiMac) assert.ok(k.indexOf('MAC ' + g.wifiMac) >= 0, k);
  if (pc) {
    const w = app.rows('PDQ_Copy').find((x) => x.serial === pc.serial);
    app.call('deleteDevice', pc.serial, 'e-waste', { warrantyOk: true });
    const kw = app.gone(pc.serial)[0].lastKnown;
    assert.ok(kw.startsWith('Last had: ' + (pc.person ? 'user ' + pc.person : '') ) || kw.startsWith('PDQ: '), kw);
    assert.ok(kw.indexOf('PDQ: ') >= 0, kw);
    assert.ok(kw.indexOf('hostname ' + w.hostname) >= 0, kw);
    assert.ok(kw.indexOf('model ' + w.model) >= 0, kw);
    if (w.mac) assert.ok(kw.indexOf('MAC ' + w.mac) >= 0, kw);
  }
  if (none) {
    app.call('deleteDevice', none.serial, 'other: test', { warrantyOk: true });
    assert.strictEqual(app.gone(none.serial)[0].lastKnown, '');
  }
});

test('what a deleted device keeps does not depend on the nightly copies: they drop it, the row still has it', () => {
  const app = fresh();
  const { cb } = pick(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const kept = app.gone(cb.serial)[0].lastKnown;
  runCopies(app); // a night later
  assert.strictEqual(app.gone(cb.serial)[0].lastKnown, kept);
});

// --- Undelete's Log entry -------------------------------------------------------------

test('Undelete leaves the Deleted_Devices row, and its Log entry says when, why, by whom and what was last known', () => {
  const app = fresh();
  const { cb } = pick(app);
  const del = app.call('deleteDevice', cb.serial, 'lost: left on the bus').value;
  const row = app.gone(cb.serial)[0];
  app.tick(3600 * 1000);
  const as = app.as(ADMIN);
  const un = as.call('undeleteDevice', cb.serial).value;
  assert.strictEqual(un.ok, true);
  assert.strictEqual(app.gone(cb.serial).length, 0, 'the row leaves Deleted_Devices');
  const inv = app.rows('Log').filter((l) => l.txId === un.txId && l.field === 'inventory')[0];
  assert.strictEqual(inv['new'], 'in');
  assert.ok(inv.old.startsWith('deleted '), inv.old);
  assert.ok(inv.old.indexOf(row.deleted) >= 0, 'when: ' + inv.old);
  assert.ok(inv.old.indexOf('by ' + TECH) >= 0, 'by whom: ' + inv.old);
  assert.ok(inv.old.indexOf('reason: lost: left on the bus') >= 0, 'why: ' + inv.old);
  assert.ok(inv.old.indexOf('last known: ' + row.lastKnown) >= 0, 'last known: ' + inv.old);
  // the Log still has the deletion itself
  const gone = app.rows('Log').filter((l) => l.txId === del.txId && l.field === 'inventory')[0];
  assert.deepStrictEqual([gone.old, gone['new']], ['in', 'deleted: lost: left on the bus']);
  assert.strictEqual(app.rows('Log').filter((l) => l.serial === cb.serial && l.field === 'inventory').length, 2);
});

test('Undo of the undelete deletes it again with the same date, reason, deleter and last known', () => {
  const app = fresh();
  const { cb } = pick(app);
  app.call('deleteDevice', cb.serial, 'broken: cracked', { warrantyOk: true });
  const first = app.gone(cb.serial)[0];
  app.tick(3600 * 1000);
  app.as(ADMIN);
  const un = app.call('undeleteDevice', cb.serial).value;
  app.tick(3600 * 1000);
  const re = app.call('undoTransaction', un.txId).value;
  assert.strictEqual(re.ok, true, re.message);
  const again = app.gone(cb.serial)[0];
  assert.ok(again, 'back in Deleted_Devices');
  assert.deepStrictEqual([again.deleted, again.reason, again.deletedBy, again.lastKnown], [first.deleted, first.reason, first.deletedBy, first.lastKnown]);
  assert.strictEqual(app.dev(cb.serial), undefined);
  // and Undo of the first Delete (back in) still restores the record, whatever its Log text says
  const del = app.rows('Log').find((l) => l.serial === cb.serial && l['new'].startsWith('deleted:')).txId;
  assert.strictEqual(app.call('undoTransaction', del).value.ok, true);
  assert.strictEqual(app.dev(cb.serial).person, first.person);
});

test('Undo of the Delete itself puts the record back and says what it undid', () => {
  const app = fresh();
  const { cb } = pick(app);
  const del = app.call('deleteDevice', cb.serial, 'lost').value;
  const r = app.call('undoTransaction', del.txId).value;
  assert.strictEqual(r.ok, true);
  assert.ok(app.dev(cb.serial));
  const inv = app.rows('Log').filter((l) => l.txId === r.txId && l.field === 'inventory')[0];
  assert.ok(/^deleted .* by astella@nssk12\.org; reason: lost/.test(inv.old), inv.old);
});

// --- the device page of a deleted device ----------------------------------------------

test('the device page of a deleted device shows the record, owner, Log, who deleted it and what was last known', () => {
  const app = fresh();
  const { cb } = pick(app);
  const owner = app.rows('People').find((p) => p.email === cb.person);
  app.call('deleteDevice', cb.serial, 'lost');
  const page = app.call('devicePage', cb.serial).value;
  assert.strictEqual(page.inInventory, false);
  assert.strictEqual(page.record.person, '', 'a deleted device has no user (T49)');
  assert.strictEqual(page.deleted.lastHad.person, cb.person, '"Last assigned to" comes from history');
  assert.strictEqual(page.names[cb.person], owner.firstName + ' ' + owner.lastName);
  assert.deepStrictEqual([page.deleted.reason, page.deleted.deletedBy], ['lost', TECH]);
  assert.ok(page.deleted.lastKnown.startsWith('Google Admin: '));
  assert.ok(page.log.some((l) => l.field === 'inventory' && /^deleted/.test(l['new'])), 'the Log shows the deletion');
  assert.strictEqual(page.names[TECH], 'Andrea Stella', 'the deleter is shown by name');
  // the page offers Undelete for a deleted device (and not for one in inventory)
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
  assert.match(html, /data-a="undelete"/);
});

test('a row from before Deleted_By existed shows who deleted it from the Log', () => {
  const app = fresh();
  const { cb } = pick(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const sh = app.gas.book.getSheetByName('Deleted_Devices');
  const head = app.ctx.Schema.tabs.Deleted_Devices;
  sh.rows[1][head.indexOf('Deleted_By')] = '';
  sh.rows[1][head.indexOf('Last_Known')] = '';
  const page = app.call('devicePage', cb.serial).value;
  assert.strictEqual(page.deleted.deletedBy, TECH);
  assert.strictEqual(page.deleted.lastKnown, '');
});

// --- an existing copy gains the columns ------------------------------------------------

test('setup adds Deleted_By and Last_Known to a copy that has neither, and fills Deleted_By from the Log', () => {
  const app = fresh();
  const { cb, pc } = pick(app);
  app.call('deleteDevice', cb.serial, 'lost');
  if (pc) { app.as(ADMIN); app.call('deleteDevice', pc.serial, 'other: spare parts'); }
  const old = plain(app.ctx.Schema.tabs.Deleted_Devices).slice(0, 14);
  assert.deepStrictEqual(old.slice(-3), ['Deleted', 'Reason', 'Tx_Id']);
  const sh = app.gas.book.getSheetByName('Deleted_Devices');
  sh.rows = sh.rows.map((r) => r.slice(0, 14));
  sh.maxCols = 14;
  app.gas.state.active = app.gas.state.owner;
  const r = app.call('setupSheet');
  assert.ok(r.value || !r.error, r.error);
  assert.strictEqual(sh.rows[0].join('|'), app.ctx.Schema.tabs.Deleted_Devices.join('|'));
  const rows = app.rows('Deleted_Devices');
  const byWho = Object.fromEntries(rows.map((x) => [x.serial, x.deletedBy]));
  assert.strictEqual(byWho[cb.serial], TECH);
  if (pc) assert.strictEqual(byWho[pc.serial], ADMIN);
  rows.forEach((x) => assert.strictEqual(x.lastKnown, '', 'what was last known cannot be recovered'));
  // a second setup changes nothing
  const snapshot = JSON.stringify(sh.rows);
  app.call('setupSheet');
  assert.strictEqual(JSON.stringify(sh.rows), snapshot);
});

// --- Search ---------------------------------------------------------------------------

test('searchList carries the deleted devices: date, reason, who, owner name; school filter applies', () => {
  const app = fresh(ADMIN);
  const { cb } = pick(app);
  const owner = app.rows('People').find((p) => p.email === cb.person);
  assert.deepStrictEqual(plain(app.call('searchList', '').value.deleted), [], 'none deleted yet');
  app.call('deleteDevice', cb.serial, 'lost: left on the bus');
  const all = app.call('searchList', '').value;
  assert.strictEqual(all.deleted.length, 1);
  const d = all.deleted[0];
  assert.deepStrictEqual([d.serial, d.school, d.role, d.person, d.reason, d.deletedBy], [cb.serial, cb.school, cb.role, cb.person, 'lost: left on the bus', ADMIN]);
  assert.strictEqual(d.name, (owner.firstName + ' ' + owner.lastName).trim());
  assert.strictEqual(d.deleted, '2026-12-09T15:00:00.000Z');
  assert.ok('number' in d);
  assert.ok(app.rows('GAdmin_Copy').find((x) => x.serial === cb.serial).model, 'the Chromebook has a model in Google Admin');
  assert.strictEqual(d.model, app.rows('GAdmin_Copy').find((x) => x.serial === cb.serial).model, 'the model Search matches on comes from what was last known');
  assert.strictEqual(all.devices.some((x) => x.serial === cb.serial), false, 'a deleted device is not in the inventory list');
  assert.strictEqual(app.call('searchList', cb.school).value.deleted.length, 1);
  const other = ['NES', 'NHS'].find((s) => s !== cb.school);
  assert.strictEqual(app.call('searchList', other).value.deleted.length, 0);
});

test('a technician sees deleted devices of the schools the list is for, like the devices', () => {
  const app = fresh();
  const { cb } = pick(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const mine = app.call('searchList', 'NPS').value;
  assert.strictEqual(mine.deleted.length, 1);
});

// --- nothing purges it ----------------------------------------------------------------

test('an Archive copy carries Deleted_Devices with the new columns; the nightly copies and Remove old Log rows leave it alone', () => {
  const app = fresh(ADMIN);
  const { cb } = pick(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const row = plain(app.gone(cb.serial)[0]);
  app.call('saveArchive', { weekly: true, folder: 'Backups' });
  assert.ok(app.call('archiveNow').value.ok);
  const file = Object.values(app.gas.state.drive.files).find((f) => /^Inventory 2026-12-09/.test(f.name));
  const tab = app.gas.books[file.id].tab('Deleted_Devices');
  assert.deepStrictEqual(plain(tab[0]).slice(-7), ['Deleted', 'Reason', 'Tx_Id', 'Deleted_By', 'Last_Known', 'Name', 'Deliberate_Spare']); // Name (T63), then Deliberate_Spare (rule 88)
  const copied = tab.find((r) => r[0] === cb.serial);
  assert.ok(copied, 'the row is in the copy');
  assert.strictEqual(copied[tab[0].indexOf('Deleted_By')], ADMIN);
  runCopies(app);
  app.tick(86400 * 1000 * 400);
  const trim = app.call('runLogTrim', 1).value;
  assert.strictEqual(trim.ok, true);
  assert.deepStrictEqual(plain(app.gone(cb.serial)[0]), row, 'untouched');
});

// --- exports --------------------------------------------------------------------------

test('the Deleted devices export is complete: Deleted_By and Last_Known columns; the AI-safe file hashes people and scrubs names', () => {
  const app = fresh(ADMIN);
  const { cb } = pick(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const full = app.call('exportTable', 'Deleted_Devices', 'full').value;
  const head = full.csv.split(/\r?\n/)[0];
  ['Serial', 'Person', 'Deleted', 'Reason', 'Tx_Id', 'Deleted_By', 'Last_Known'].forEach((h) => assert.ok(head.split(',').includes(h), h + ' in ' + head));
  assert.ok(full.csv.indexOf(cb.person) >= 0, 'the full file names the owner');
  assert.ok(full.csv.indexOf(ADMIN) >= 0, 'and who deleted it');
  const ai = app.call('exportTable', 'Deleted_Devices', 'ai').value;
  assert.ok(ai.csv.indexOf(cb.person) < 0, 'no owner email in the AI-safe file');
  assert.ok(ai.csv.indexOf(ADMIN) < 0, 'no deleter email in the AI-safe file');
  const k = app.gone(cb.serial)[0].lastKnown;
  const user = (/last user ([^;]+)/.exec(k) || [])[1];
  if (user && /@/.test(user)) assert.ok(ai.csv.indexOf(user) < 0, 'no last user email in the AI-safe file');
});
