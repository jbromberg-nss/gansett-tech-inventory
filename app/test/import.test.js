// Management → Import (T28, T53, T55): the devices type: a review of every row and conflict, each problem row fixed or
// skipped on the page (ADR-0005 rule 28), then one transaction for what is left. The device-assignment and the
// students and staff types have their own files (importassign, importroster, importsamples).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const CSV = [
  'Service Tag,Model,School,Role,Room,Warranty End,Email,Cost',
  '5CDNEW1,Dell 3120,NPS,spare,101,2029-08-31,,250',
  '"5CDNEW2","Dell 3120, 2-in-1",nps,Library Loaner,,8/31/2029,,250',
  '5CDNEW3,Dell 3120,NPS,,,,ppiastri99@nssk12.org,250',
  'FXVM0SD,Dell 3100,NPS,,,,,0',
  '5CDNEW1,Dell 3120,NPS,,,,,0',
  '5CDNEW4,Dell 3120,Mars,,,,,0',
  '5CDNEW5,Dell 3120,NHS,,,,nobody@nssk12.org,0',
  '5CDNEW6,Dell 3120,NPS,,,,,0'
].join('\r\n');

test('preview: new, already, problems; aliases for headers; numbers given out', () => {
  const app = makeApp({ as: ADMIN });
  const p = app.call('previewImport', CSV).value;
  assert.ok(p.ok, p.message);
  const by = (l) => p.rows.find((r) => r.line === l);
  assert.strictEqual(by(2).status, 'new');
  assert.strictEqual(by(2).role, 'spare');
  assert.strictEqual(by(3).model, 'Dell 3120, 2-in-1');
  assert.strictEqual(by(3).role, 'library loaner');
  assert.match(by(3).number, /^L\d+$/);
  assert.strictEqual(by(3).warrantyEnd, '2029-08-31');
  assert.strictEqual(by(5).status, 'already');
  assert.match(by(6).problem, /Also on line 2/);
  assert.match(by(7).problem, /School must be one of/);
  assert.match(by(8).problem, /No user nobody@nssk12.org/);
  assert.match(by(9).problem, /^Role is required: spare, library loaner/, 'a blank role is a problem, no longer a spare (T46)');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.unknown)), ['Cost']);
  // every problem row says how it is fixed on the page (rule 28)
  const kind = (l) => (by(l).asks || []).map((a) => a.kind);
  assert.deepStrictEqual([kind(6), kind(7), kind(8), kind(9)], [['dupe'], ['school'], ['user'], ['role']]);
  assert.strictEqual(p.blocking, p.counts.problem);
  assert.ok(p.blocking >= 4);
});

test('import: nothing runs until every problem row is fixed or skipped; then one transaction, one Undo; techs may not', () => {
  const app = makeApp({ as: ADMIN });
  const assignee = app.rows('People').find((p) => p.role === 'student').email;
  const csv = CSV.replace('ppiastri99@nssk12.org', assignee);
  // the rows with a problem hold the whole run back: nothing is skipped silently
  const held = app.call('runImport', csv, 'devices', {}).value;
  assert.strictEqual(held.ok, false);
  assert.match(held.message, /still need a decision/);
  assert.strictEqual(app.rows('Devices').filter((d) => /^5CDNEW/.test(d.serial)).length, 0, 'nothing was written');
  // fix line 7's school and role, take line 8's user off, skip the duplicate (6) and line 9
  const choices = { 6: { skip: true }, 7: { school: 'NPS', role: 'spare' }, 8: { noUser: true, role: 'spare' }, 9: { skip: true } };
  const p = app.call('previewImport', csv, 'devices', choices).value;
  assert.strictEqual(p.blocking, 0, JSON.stringify(p.rows.filter((r) => r.status === 'problem')));
  assert.deepStrictEqual(p.rows.filter((r) => r.line >= 6).map((r) => r.status), ['skipped', 'new', 'new', 'skipped']);
  const r = app.call('runImport', csv, 'devices', choices).value;
  assert.ok(r.ok, r.message);
  const added = app.rows('Devices').filter((d) => /^5CDNEW/.test(d.serial));
  assert.deepStrictEqual(added.map((d) => d.serial).sort(), ['5CDNEW1', '5CDNEW2', '5CDNEW3', '5CDNEW4', '5CDNEW5']);
  assert.strictEqual(added.find((d) => d.serial === '5CDNEW3').person, assignee);
  assert.strictEqual(added.find((d) => d.serial === '5CDNEW3').role, 'assigned');
  assert.strictEqual(added.find((d) => d.serial === '5CDNEW4').school, 'NPS');
  assert.strictEqual(added.find((d) => d.serial === '5CDNEW5').person, '');
  const txs = new Set(app.rows('Log').filter((l) => /^5CDNEW/.test(l.serial)).map((l) => l.txId));
  assert.strictEqual(txs.size, 1);
  const again = app.call('runImport', csv, 'devices', choices).value;
  assert.strictEqual(again.ok, false);
  const u = app.call('undoTransaction', r.txId);
  assert.ok(u.value.ok, JSON.stringify(u.value));
  assert.strictEqual(app.rows('Devices').filter((d) => /^5CDNEW/.test(d.serial)).length, 0);
  app.as('astella@nssk12.org');
  assert.match(app.call('previewImport', CSV).error || '', /Only admins/);
  assert.match(app.call('runImport', CSV, 'devices', {}).error || '', /Only admins/);
});

test('a file without a serial column, or over 300 rows, is refused whole; a missing school column is asked for on the page', () => {
  const app = makeApp({ as: ADMIN });
  assert.match(app.call('previewImport', 'Model,Room\nx,y').value.message, /needs a serial column/);
  const noSchool = app.call('previewImport', 'Serial,Role\nNOSCH001,spare').value;
  assert.strictEqual(noSchool.rows[0].asks[0].kind, 'school', 'blank school: asked, not refused');
  const big = ['Serial,School'].concat(Array.from({ length: 301 }, (_, i) => '5CDB' + i + ',NPS')).join('\n');
  assert.match(app.call('previewImport', big).value.message, /At most 300 rows/);
});

test('a blank warranty end comes from the same batch (last 3 characters, same model), in the file or the record (T08)', () => {
  const app = makeApp({ as: ADMIN });
  const csv = [
    'Serial,Model,School,Role,Warranty end',
    'AAA1XYZ,Dell 3120,NPS,spare,2029-06-30',
    'BBB2XYZ,Dell 3120,NPS,spare,',       // same batch as line 2: offered
    'CCC3XYZ,Dell 3189,NPS,spare,',       // same tail, other model: not offered
    'DDD4QQQ,Dell 3120,NPS,spare,',       // no batch
    'EEE5RRR,Dell 3120,NPS,spare,2030-01-31',
    'FFF6RRR,Dell 3120,NPS,spare,2030-02-28',
    'GGG7RRR,Dell 3120,NPS,spare,'        // the batch disagrees: not offered
  ].join('\n');
  const p = app.call('previewImport', csv).value;
  const by = (s) => p.rows.find((r) => r.serial === s);
  assert.strictEqual(by('BBB2XYZ').warrantyEnd, '2029-06-30');
  assert.strictEqual(by('BBB2XYZ').warrantyFrom, 'AAA1XYZ');
  assert.strictEqual(by('CCC3XYZ').warrantyEnd, '');
  assert.strictEqual(by('DDD4QQQ').warrantyEnd, '');
  assert.strictEqual(by('GGG7RRR').warrantyEnd, '');
  assert.strictEqual(by('AAA1XYZ').warrantyFrom, undefined);
  assert.ok(app.call('runImport', csv, 'devices', {}).value.ok);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'BBB2XYZ').warrantyEnd, '2029-06-30');

  // Later, one more of the batch from the record, by file or on its page.
  const p2 = app.call('previewImport', 'Serial,Model,School,Role\nHHH8XYZ,Dell 3120,NPS,spare').value;
  assert.strictEqual(p2.rows[0].warrantyEnd, '2029-06-30');
  const page = app.call('devicePage', 'DDD4QQQ').value;
  assert.strictEqual(page.batchWarranty, null);
  app.call('editDevice', 'DDD4QQQ', { warrantyEnd: '' });
  assert.ok(app.call('runImport', 'Serial,Model,School,Role\nZZZ9QQQ,Dell 3120,NPS,spare', 'devices', {}).value.ok);
  app.call('editDevice', 'ZZZ9QQQ', { warrantyEnd: '2031-03-31' });
  const offer = app.call('devicePage', 'DDD4QQQ').value.batchWarranty;
  assert.deepStrictEqual(offer, { date: '2031-03-31', from: 'ZZZ9QQQ', n: 1 });
  assert.strictEqual(app.call('devicePage', 'ZZZ9QQQ').value.batchWarranty, null, 'no offer once it has a date');
});

// The imports folder (2026-12-15): files an admin put in tech-inventory-imports in Drive,
// next to the master record. Picked by hand on Management → Import; never read on a schedule.
test('imports folder: lists only csv/tsv/txt files, newest first; reads only from that folder; admins only', () => {
  const app = makeApp({ as: ADMIN });
  const docs = app.gas.state.drive.root.getFoldersByName('Docs').next();
  const first = app.call('importFiles').value;
  assert.strictEqual(first.folder, 'tech-inventory-imports');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(first.files)), [], 'made on first look, empty');
  const folder = docs.getFoldersByName('tech-inventory-imports').next();
  const old = folder.createFile('june.csv', 'Serial,School\n5CDOLD1,NPS', 'text/csv');
  old.updated = new Date('2026-06-01T10:00:00Z');
  const fresh = folder.createFile('august.tsv', 'Serial\tSchool\n5CDFRESH1\tNHS', 'text/tab-separated-values');
  fresh.updated = new Date('2026-08-20T10:00:00Z');
  folder.createFile('picture.png', 'not a table', 'image/png');
  const outside = docs.createFile('elsewhere.csv', 'Serial,School\n5CDOUT1,NPS', 'text/csv');

  const list = app.call('importFiles').value;
  assert.deepStrictEqual(list.files.map((f) => f.name), ['august.tsv', 'june.csv']);
  assert.ok(list.files[0].size > 0 && list.files[0].updated.startsWith('2026-08-20'));

  const got = app.call('importFileText', fresh.id).value;
  assert.strictEqual(got.name, 'august.tsv');
  assert.match(app.call('previewImport', got.text).value.rows[0].serial, /5CDFRESH1/);
  assert.match(app.call('importFileText', outside.id).error, /not in the tech-inventory-imports folder/, 'a file elsewhere in Drive is refused');
  assert.match(app.call('importFileText', 'no-such-id').error, /not in the tech-inventory-imports folder/);
  const png = [...Object.values(app.gas.state.drive.files)].find((f) => f.name === 'picture.png');
  assert.match(app.call('importFileText', png.id).error, /not in the tech-inventory-imports folder/, 'only csv, tsv and txt');
  const big = folder.createFile('huge.csv', 'x'.repeat(1000001), 'text/csv');
  assert.match(app.call('importFileText', big.id).error, /over 1 MB/);

  const tech = app.as('astella@nssk12.org');
  assert.match(tech.call('importFiles').error, /admin/i);
  assert.match(tech.call('importFileText', fresh.id).error, /admin/i);
});

// --- the review: every problem row is fixed on the page or skipped (ADR-0005 rule 28) ---------

const plain = (x) => JSON.parse(JSON.stringify(x));
const dev = (app, s) => app.rows('Devices').find((d) => d.serial === s);

test('each kind of problem has its own fix: school, role, room, number, warranty end, MAC, user; and always Skip', () => {
  const app = makeApp({ as: ADMIN });
  const csv = ['Serial,School,Role,Room,Number,Warranty end,MAC,Email',
    'FIX00001,,spare,,,,,',                       // 2 school
    'FIX00002,NPS,,,,,,',                         // 3 role
    'FIX00003,NPS,kiosk,,,,,',                    // 4 room
    'FIX00004,NPS,library loaner,,L1,,,',         // 5 number taken (FXW6W40 has L1 at NPS)
    'FIX00005,NPS,spare,,,not a date,,',          // 6 warranty
    'FIX00006,NPS,spare,,,,zz:zz,',               // 7 mac
    'FIX00007,NPS,spare,,,,,nobody@nssk12.org',   // 8 user
    'x,NPS,spare,,,,,'].join('\n');               // 9 serial
  const p = app.call('previewImport', csv, 'devices', {}).value;
  const kinds = p.rows.map((r) => (r.asks || []).map((a) => a.kind).join());
  assert.deepStrictEqual(kinds, ['school', 'role', 'room', 'number', 'warranty', 'mac', 'user', 'skip']);
  assert.strictEqual(p.blocking, 8);
  // the typed fix replaces the file's value, then the same checks run again
  const fixed = app.call('previewImport', csv, 'devices', {
    2: { school: 'NPS' }, 3: { role: 'spare' }, 4: { room: 'Front desk' }, 5: { number: 'L900' }, 6: { warrantyEnd: '' }, 7: { mac: '' }, 8: { noUser: true }, 9: { skip: true }
  }).value;
  assert.deepStrictEqual(fixed.rows.map((r) => r.status), ['new', 'new', 'new', 'new', 'new', 'new', 'new', 'skipped']);
  assert.strictEqual(fixed.blocking, 0);
  assert.strictEqual(fixed.rows[3].number, 'L900');
  assert.strictEqual(fixed.rows[2].room, 'Front desk');
  // a fix that is itself wrong leaves the row a problem
  const bad = app.call('previewImport', csv, 'devices', { 2: { school: 'Mars' }, 3: { role: 'wizard' } }).value;
  assert.deepStrictEqual([bad.rows[0].status, bad.rows[1].status], ['problem', 'problem']);
});

test('a serial on two lines: the first is kept; the later row asks to be skipped or to take over', () => {
  const app = makeApp({ as: ADMIN });
  const csv = ['Serial,School,Role', 'DUP00001,NPS,spare', 'DUP00002,NPS,spare', 'dup00001,NHS,spare', 'DUP00001,NPS,spare'].join('\n');
  const p = app.call('previewImport', csv, 'devices', {}).value;
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['new', 'new', 'problem', 'problem']);
  assert.match(p.rows[2].problem, /Also on line 2/);
  assert.strictEqual(p.rows[2].asks[0].kind, 'dupe');
  // skip both later rows: the first stays
  const skipped = app.call('previewImport', csv, 'devices', { 4: { skip: true }, 5: { skip: true } }).value;
  assert.deepStrictEqual(skipped.rows.map((r) => r.status), ['new', 'new', 'skipped', 'skipped']);
  // or take over with line 4: line 2 is replaced, line 5 is skipped
  const take = app.call('previewImport', csv, 'devices', { 4: { keep: true }, 5: { skip: true } }).value;
  assert.deepStrictEqual(take.rows.map((r) => r.status), ['skipped', 'new', 'new', 'skipped']);
  assert.match(take.rows[0].text, /Replaced by line 4/);
  assert.ok(app.call('runImport', csv, 'devices', { 4: { keep: true }, 5: { skip: true } }).value.ok);
  assert.strictEqual(dev(app, 'DUP00001').school, 'NHS', 'the row that was kept');
});

test('a serial in Deleted devices is one group: unticked it stays deleted, ticked it comes back through the import', () => {
  const app = makeApp({ as: ADMIN });
  const serial = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare').serial;
  assert.ok(app.call('deleteDevice', serial, 'lost: left on a bus').value.ok);
  assert.ok(app.rows('Deleted_Devices').some((d) => d.serial === serial));
  const csv = ['Serial,School,Role', serial + ',NPS,spare', 'GONE0002,NPS,spare'].join('\n');
  const p = app.call('previewImport', csv, 'devices', {}).value;
  assert.strictEqual(p.rows[0].status, 'deleted');
  assert.strictEqual(p.rows[0].deleted.reason, 'lost: left on a bus');
  assert.strictEqual(p.blocking, 0, 'unticked is a decision: it does not hold the import back');
  assert.strictEqual(p.counts.deleted, 1);
  // unticked by default: the import leaves it deleted
  const r1 = app.call('runImport', csv, 'devices', {}).value;
  assert.ok(r1.ok, r1.message);
  assert.ok(app.rows('Deleted_Devices').some((d) => d.serial === serial), 'still deleted');
  assert.strictEqual(dev(app, serial), undefined);
  assert.ok(dev(app, 'GONE0002'));
  // ticked: one more import brings it back, bare, in its own transaction with its Undo
  const csv2 = ['Serial,School,Role', serial + ',NPS,spare'].join('\n');
  const ticked = app.call('previewImport', csv2, 'devices', { 2: { undelete: true } }).value;
  assert.strictEqual(ticked.rows[0].status, 'undelete');
  const r2 = app.call('runImport', csv2, 'devices', { 2: { undelete: true } }).value;
  assert.ok(r2.ok, r2.message);
  const back = dev(app, serial);
  assert.deepStrictEqual([back.role, back.person, back.room, back.number], ['spare', '', '', ''], 'bare: a spare with no user, room or number');
  assert.strictEqual(app.rows('Deleted_Devices').filter((d) => d.serial === serial).length, 0);
  const u = app.call('undoTransaction', r2.txId).value;
  assert.ok(u.ok, JSON.stringify(u));
  assert.strictEqual(dev(app, serial), undefined, 'Undo puts it back in Deleted devices');
  assert.strictEqual(app.rows('Deleted_Devices').filter((d) => d.serial === serial).length, 1);
});

test('a row for a serial already in the record is shown and skipped, with its email ignored', () => {
  const app = makeApp({ as: ADMIN });
  const d = app.rows('Devices').find((x) => x.role === 'assigned');
  const p = app.call('previewImport', 'Serial,School,Role,Email\n' + d.serial + ',NPS,spare,someone@nssk12.org', 'devices', {}).value;
  assert.strictEqual(p.rows[0].status, 'already');
  assert.strictEqual(p.blocking, 0);
  assert.match(p.rows[0].text, /Device assignments/);
  assert.strictEqual(app.call('runImport', 'Serial,School,Role,Email\n' + d.serial + ',NPS,spare,', 'devices', {}).value.ok, false, 'nothing to import');
});

test('the imported file moves through one seam for every type, after the transaction', () => {
  const app = makeApp({ as: ADMIN });
  const calls = [];
  app.ctx.Import.fileDone_ = (tech, type, source, txId) => { calls.push([tech.email, type, source, txId]); return { folder: 'imported', name: 'moved.csv' }; };
  const src = { id: 'file-1', name: 'june.csv' };
  const r = app.call('runImport', 'Serial,School,Role\nSEAM0001,NPS,spare', 'devices', {}, src).value;
  assert.ok(r.ok, r.message);
  assert.deepStrictEqual(plain(calls), [[ADMIN, 'devices', src, r.txId]]);
  assert.deepStrictEqual(plain(r.file), { folder: 'imported', name: 'moved.csv' });
  // a refused run moves nothing
  app.call('runImport', 'Serial,School,Role\nSEAM0001,NPS,spare', 'devices', {}, src);
  assert.strictEqual(calls.length, 1);
  // pasted text has no file to move
  app.call('runImport', 'Serial,School,Role\nSEAM0002,NPS,spare', 'devices', {});
  assert.strictEqual(calls[1][2], null);
  // a roster compare changes nothing; its Done moves the file too
  const d = app.call('importDone', 'students', src).value;
  assert.strictEqual(calls[2][1], 'students');
  assert.deepStrictEqual(plain(d.file), { folder: 'imported', name: 'moved.csv' });
});

test('students and staff files are never imported; an unknown type or odd choices are refused or ignored', () => {
  const app = makeApp({ as: ADMIN });
  assert.match(app.call('runImport', 'ID\n999000', 'students', {}).error, /changes nothing/);
  assert.match(app.call('runImport', 'ID\n9001', 'staff', {}).error, /changes nothing/);
  assert.match(app.call('previewImport', 'Serial,School\nx,NPS', 'wizards', {}).error, /Pick an import type/);
  // choices are plain data: junk keys and wrong types are dropped, never run
  const p = app.call('previewImport', 'Serial,School,Role\nJUNK0001,NPS,spare', 'devices', { 2: { skip: 'yes', school: { x: 1 }, evil: true }, '__proto__': { skip: true } }).value;
  assert.strictEqual(p.rows[0].status, 'new');
});

// T54 (ADR-0005 rule 29): after an import the file moves to tech-inventory-imports/imported/, renamed
// with the date, type and technician; the result and the Log say so. (Import.fileDone_ is the seam
// every type goes through; the test above checks the seam is called, these check what it does.)
function importsFolder(app) {
  const docs = app.gas.state.drive.root.getFoldersByName('Docs').next();
  return docs.getFoldersByName('tech-inventory-imports').next();
}
const GOOD = 'Serial,School,Role,Room\r\n5CDMOVE1,NPS,spare,\r\n5CDMOVE2,NPS,spare,\r\n';
const srcOf = (f) => ({ id: f.id, name: f.name });

test('an imported file moves to imported/, renamed <date> <type> (<technician>) <name>; the result and the Log name it', () => {
  const app = makeApp({ as: ADMIN });
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  const imports = importsFolder(app);
  const done = imports.getFoldersByName('imported');
  assert.ok(done.hasNext(), 'setup made the imported folder inside the imports folder');
  const doneFolder = done.next();
  const file = imports.createFile('spring-packing-list.csv', GOOD, 'text/csv');
  const r = app.call('runImport', GOOD, 'devices', {}, srcOf(file)).value;
  assert.strictEqual(r.ok, true, r.message);
  const day = app.ctx.Archive.localDay(new Date(clock));
  const moved = day + ' devices (sdomenicali) spring-packing-list.csv';
  assert.strictEqual(file.name, moved);
  assert.strictEqual(file.folder, doneFolder, 'it sits in imported/');
  assert.deepStrictEqual(plain(r.file), { folder: 'tech-inventory-imports/imported', name: moved, from: 'spring-packing-list.csv' });
  // it is no longer offered in the imports folder (the four samples are not offered either)
  assert.deepStrictEqual(plain(app.call('importFiles').value.files), []);
  // the Log entry joins the import's transaction, names the file and where it went, and leaves Undo available
  const rows = app.rows('Log').filter((l) => l.txId === r.txId);
  const entry = rows.find((l) => l.field === 'imported file');
  assert.ok(entry, 'a Log entry for the file');
  assert.deepStrictEqual([entry.old, entry['new'], entry.action, entry.tech], ['spring-packing-list.csv', 'tech-inventory-imports/imported/' + moved, 'Import', ADMIN]);
  assert.ok(rows.some((l) => l.system === 'Record' && l.serial === '5CDMOVE1'));
  assert.notStrictEqual(entry.system, 'Setting', 'a Setting row would hide the Undo button of the import');
  assert.strictEqual(app.call('undoTransaction', r.txId).value.ok, true, 'the import can still be undone');
  assert.strictEqual(file.folder, doneFolder, 'Undo leaves the file where it is');
});

test('every type moves its file: a device-assignments file, and a roster compare (a Log entry of its own)', () => {
  const app = makeApp({ as: ADMIN });
  const imports = importsFolder(app);
  const held = new Set(app.rows('Devices').map((d) => d.person));
  const person = app.rows('People').find((p) => p.role === 'student' && !held.has(p.email) && !p.suspended);
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS' && !d.person);
  const text = 'Serial,Email\r\n' + spare.serial + ',' + person.email + '\r\n';
  const a = imports.createFile('assign.csv', text, 'text/csv');
  const r = app.call('runImport', text, 'assignments', {}, srcOf(a)).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.match(a.name, /^\d{4}-\d\d-\d\d device assignments \(sdomenicali\) assign\.csv$/);
  const roster = imports.createFile('roster.csv', 'Email\nx', 'text/csv');
  const d = app.call('importDone', 'students', srcOf(roster)).value;
  assert.match(roster.name, /^\d{4}-\d\d-\d\d students \(sdomenicali\) roster\.csv$/);
  assert.deepStrictEqual(plain(d.file), { folder: 'tech-inventory-imports/imported', name: roster.name, from: 'roster.csv' });
  const e = app.rows('Log').find((l) => l.field === 'imported file' && l.old === 'roster.csv');
  assert.ok(e);
  assert.strictEqual(e.system, 'Setting', 'its own transaction has nothing to undo');
  assert.strictEqual(e.action, 'Import students');
  assert.strictEqual(e['new'], 'tech-inventory-imports/imported/' + roster.name);
});

test('pasted text, or a file picked on this computer, has no file to move: nothing moves and the page says nothing about a file', () => {
  const app = makeApp({ as: ADMIN });
  const imports = importsFolder(app);
  const other = imports.createFile('waiting.csv', 'Serial,School\n5CDOTHER,NPS', 'text/csv');
  const r = app.call('runImport', GOOD, 'devices', {}).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.file, null);
  assert.ok(!/moved|could not/.test(r.message), r.message);
  assert.strictEqual(other.folder, imports, 'a file nobody imported stays');
  assert.ok(!app.rows('Log').some((l) => l.field === 'imported file'));
});

test('a file whose import did nothing stays; the four sample files and files outside the imports folder are never moved', () => {
  const app = makeApp({ as: ADMIN });
  const imports = importsFolder(app);
  const docs = app.gas.state.drive.root.getFoldersByName('Docs').next();
  const again = imports.createFile('again.csv', 'Serial,School,Role\nFXVM0SD,NPS,spare', 'text/csv');
  const nothing = app.call('runImport', 'Serial,School,Role\nFXVM0SD,NPS,spare', 'devices', {}, srcOf(again)).value;
  assert.strictEqual(nothing.ok, false);
  assert.deepStrictEqual([again.folder, again.name], [imports, 'again.csv']);
  // a sample
  const sample = [...Object.values(app.gas.state.drive.files)].find((f) => f.name === 'sample-devices.csv' && f.folder === imports);
  assert.ok(sample, 'setup keeps the sample in the imports folder');
  const r1 = app.call('runImport', GOOD, 'devices', {}, srcOf(sample)).value;
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.file, null);
  assert.match(r1.message, /sample file stays/);
  assert.deepStrictEqual([sample.folder, sample.name], [imports, 'sample-devices.csv']);
  // a file elsewhere in Drive
  const outside = docs.createFile('elsewhere.csv', 'Serial,School,Role\n5CDOUT01,NPS,spare', 'text/csv');
  const r2 = app.call('runImport', 'Serial,School,Role\n5CDOUT01,NPS,spare', 'devices', {}, srcOf(outside)).value;
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.file, null);
  assert.match(r2.message, /not in the tech-inventory-imports folder/);
  assert.deepStrictEqual([outside.folder, outside.name], [docs, 'elsewhere.csv']);
});

test('a second file with the same new name the same day gets (2)', () => {
  const app = makeApp({ as: ADMIN });
  const imports = importsFolder(app);
  const a = imports.createFile('list.csv', 'Serial,School,Role\n5CDDUP01,NPS,spare', 'text/csv');
  const b = imports.createFile('list.csv', 'Serial,School,Role\n5CDDUP02,NPS,spare', 'text/csv');
  assert.ok(app.call('runImport', 'Serial,School,Role\n5CDDUP01,NPS,spare', 'devices', {}, srcOf(a)).value.file);
  const second = app.call('runImport', 'Serial,School,Role\n5CDDUP02,NPS,spare', 'devices', {}, srcOf(b)).value;
  assert.ok(second.file);
  assert.notStrictEqual(a.name, b.name);
  assert.match(b.name, / list \(2\)\.csv$/);
});

test('the import still runs when the file cannot be moved, and the message says it is still in the imports folder', () => {
  const app = makeApp({ as: ADMIN });
  const imports = importsFolder(app);
  const file = imports.createFile('stuck.csv', GOOD, 'text/csv');
  file.moveTo = () => { throw new Error('Drive would not move it'); };
  const r = app.call('runImport', GOOD, 'devices', {}, srcOf(file)).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.file, null);
  assert.match(r.message, /The import ran, but stuck\.csv could not be moved/);
  assert.match(r.message, /still in the tech-inventory-imports folder/);
  assert.strictEqual(file.name, 'stuck.csv', 'not renamed either');
  assert.ok(app.rows('Devices').some((d) => d.serial === '5CDMOVE1'));
  // a file that was already gone
  const gone = imports.createFile('gone.csv', 'Serial,School,Role\n5CDGONE1,NPS,spare', 'text/csv');
  gone.trashed = true;
  const r2 = app.call('runImport', 'Serial,School,Role\n5CDGONE1,NPS,spare', 'devices', {}, srcOf(gone)).value;
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.file, null);
  assert.match(r2.message, /not moved/);
  // a roster compare whose file cannot be moved says so in its answer
  const roster = imports.createFile('r2.csv', 'Email\nx', 'text/csv');
  roster.moveTo = () => { throw new Error('no'); };
  const d = app.call('importDone', 'staff', srcOf(roster)).value;
  assert.strictEqual(d.file, null);
  assert.match(d.message, /could not be moved/);
});
