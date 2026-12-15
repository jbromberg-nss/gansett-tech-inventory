// Management → Import (T28): preview, then one transaction for the new rows.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const CSV = [
  'Service Tag,Model,School,Role,Room,Warranty End,Email,Cost',
  '5CDNEW1,Dell 3120,NPS,,101,2029-08-31,,250',
  '"5CDNEW2","Dell 3120, 2-in-1",nps,Library Loaner,,8/31/2029,,250',
  '5CDNEW3,Dell 3120,NPS,,,,ppiastri99@nssk12.org,250',
  'FXVM0SD,Dell 3100,NPS,,,,,0',
  '5CDNEW1,Dell 3120,NPS,,,,,0',
  '5CDNEW4,Dell 3120,Mars,,,,,0',
  '5CDNEW5,Dell 3120,NHS,,,,nobody@nssk12.org,0'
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
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.unknown)), ['Cost']);
});

test('import: the new rows in one transaction; one Undo removes them all; techs may not', () => {
  const app = makeApp({ as: ADMIN });
  const assignee = app.rows('People').find((p) => p.role === 'student').email;
  const csv = CSV.replace('ppiastri99@nssk12.org', assignee);
  const r = app.call('importDevices', csv).value;
  assert.ok(r.ok, r.message);
  const added = app.rows('Devices').filter((d) => /^5CDNEW/.test(d.serial));
  assert.strictEqual(added.length, 3);
  assert.strictEqual(added.find((d) => d.serial === '5CDNEW3').person, assignee);
  assert.strictEqual(added.find((d) => d.serial === '5CDNEW3').role, 'assigned');
  const txs = new Set(app.rows('Log').filter((l) => /^5CDNEW/.test(l.serial)).map((l) => l.txId));
  assert.strictEqual(txs.size, 1);
  const again = app.call('importDevices', csv).value;
  assert.strictEqual(again.ok, false);
  const u = app.call('undoTransaction', r.txId);
  assert.ok(u.value.ok, JSON.stringify(u.value));
  assert.strictEqual(app.rows('Devices').filter((d) => /^5CDNEW/.test(d.serial)).length, 0);
  app.as('astella@nssk12.org');
  assert.match(app.call('previewImport', CSV).error || '', /Only admins/);
});

test('a file without a serial or school column, or over 300 rows, is refused whole', () => {
  const app = makeApp({ as: ADMIN });
  assert.match(app.call('previewImport', 'Model,Room\nx,y').value.message, /needs a serial and a school column/);
  const big = ['Serial,School'].concat(Array.from({ length: 301 }, (_, i) => '5CDB' + i + ',NPS')).join('\n');
  assert.match(app.call('previewImport', big).value.message, /At most 300 rows/);
});

test('a blank warranty end comes from the same batch (last 3 characters, same model), in the file or the record (T08)', () => {
  const app = makeApp({ as: ADMIN });
  const csv = [
    'Serial,Model,School,Warranty end',
    'AAA1XYZ,Dell 3120,NPS,2029-06-30',
    'BBB2XYZ,Dell 3120,NPS,',       // same batch as line 2: offered
    'CCC3XYZ,Dell 3189,NPS,',       // same tail, other model: not offered
    'DDD4QQQ,Dell 3120,NPS,',       // no batch
    'EEE5RRR,Dell 3120,NPS,2030-01-31',
    'FFF6RRR,Dell 3120,NPS,2030-02-28',
    'GGG7RRR,Dell 3120,NPS,'        // the batch disagrees: not offered
  ].join('\n');
  const p = app.call('previewImport', csv).value;
  const by = (s) => p.rows.find((r) => r.serial === s);
  assert.strictEqual(by('BBB2XYZ').warrantyEnd, '2029-06-30');
  assert.strictEqual(by('BBB2XYZ').warrantyFrom, 'AAA1XYZ');
  assert.strictEqual(by('CCC3XYZ').warrantyEnd, '');
  assert.strictEqual(by('DDD4QQQ').warrantyEnd, '');
  assert.strictEqual(by('GGG7RRR').warrantyEnd, '');
  assert.strictEqual(by('AAA1XYZ').warrantyFrom, undefined);
  assert.ok(app.call('importDevices', csv).value.ok);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'BBB2XYZ').warrantyEnd, '2029-06-30');

  // Later, one more of the batch from the record, by file or on its page.
  const p2 = app.call('previewImport', 'Serial,Model,School\nHHH8XYZ,Dell 3120,NPS').value;
  assert.strictEqual(p2.rows[0].warrantyEnd, '2029-06-30');
  const page = app.call('devicePage', 'DDD4QQQ').value;
  assert.strictEqual(page.batchWarranty, null);
  app.call('editDevice', 'DDD4QQQ', { warrantyEnd: '' });
  assert.ok(app.call('importDevices', 'Serial,Model,School\nZZZ9QQQ,Dell 3120,NPS').value.ok);
  app.call('editDevice', 'ZZZ9QQQ', { warrantyEnd: '2031-03-31' });
  const offer = app.call('devicePage', 'DDD4QQQ').value.batchWarranty;
  assert.deepStrictEqual(offer, { date: '2031-03-31', from: 'ZZZ9QQQ', n: 1 });
  assert.strictEqual(app.call('devicePage', 'ZZZ9QQQ').value.batchWarranty, null, 'no offer once it has a date');
});
