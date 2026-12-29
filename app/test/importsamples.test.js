// T53 (ADR-0005 rule 26): a sample file for each import type, offered as a download and kept in the
// tech-inventory-imports folder in Drive (setup and the Import page put it back when it is missing).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const TYPES = ['devices', 'assignments', 'students', 'staff'];
const plain = (x) => JSON.parse(JSON.stringify(x));
const folder = (app) => app.gas.state.drive.root.getFoldersByName('Docs').next().getFoldersByName('tech-inventory-imports').next();
const names = (app) => { const out = []; const it = folder(app).getFiles(); while (it.hasNext()) out.push(it.next().getName()); return out.sort(); };

test('each type has a sample file to download, named for its type, that its own reader accepts', () => {
  const app = makeApp({ as: ADMIN });
  const files = {};
  for (const t of TYPES) {
    const s = app.call('importSample', t).value;
    files[t] = s.filename;
    assert.match(s.filename, /^sample-.*\.csv$/);
    assert.ok(s.text.split(/\r?\n/).length > 3, t + ' has example rows');
    const got = plain(app.ctx.Import.records(s.text, t));
    assert.deepStrictEqual(got.missing, [], t + ' has every column it needs');
    assert.deepStrictEqual(got.unknown, [], t + ' uses only columns it reads');
    const p = app.call('previewImport', s.text, t, {}).value;
    assert.strictEqual(p.ok, true, t + ': ' + p.message);
  }
  assert.strictEqual(new Set(Object.values(files)).size, 4, 'four different files');
  assert.match(app.call('importSample', 'wizards').error, /Pick an import type/);
});

test('the sample for device assignments starts with the optional Action column and shows every action', () => {
  const app = makeApp({ as: ADMIN });
  const text = app.call('importSample', 'assignments').value.text;
  assert.match(text.split(/\r?\n/)[0], /^Action,/);
  const used = new Set(text.split(/\r?\n/).slice(1).filter(Boolean).map((l) => l.split(',')[0]));
  ['assign', 'replace', 'add', 'unassign', 'skip', ''].forEach((a) => assert.ok(used.has(a), 'a row with action "' + a + '"'));
});

test('the sample files use made-up values only: FX serials, F1 drivers and staff, the district domain', () => {
  const app = makeApp({ as: ADMIN });
  const people = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  for (const t of TYPES) {
    const { text } = app.call('importSample', t).value;
    const rows = app.ctx.Import.parse(text);
    const head = rows[0].map((h) => h.toLowerCase());
    rows.slice(1).forEach((r) => {
      head.forEach((h, i) => {
        const v = r[i];
        if (!v) return;
        if (/serial/.test(h)) assert.match(v, /^FX/, t + ': serial ' + v);
        if (h === 'email') {
          assert.ok(people[v], t + ': ' + v + ' is an F1 fixture person');
          assert.match(v, /@nssk12\.org$/);
        }
        if (/^(id|student_number|staff_id)$/.test(h)) {
          const p = app.rows('People').find((x) => x.secondId === v);
          assert.ok(p, t + ': ID ' + v + ' is an F1 fixture ID');
        }
      });
    });
  }
});

test('sample emails take the district\'s email domain', () => {
  const app = makeApp({ as: ADMIN }).district({ emailDomain: 'example.org' });
  app.ctx.District.begin(); // what every page call does first
  for (const t of TYPES) assert.doesNotMatch(app.ctx.Import.sample(t).text, /nssk12/);
  assert.match(app.ctx.Import.sample('staff').text, /@example\.org/);
});

test('setup puts the four samples in the imports folder; the Import page puts back any that is missing', () => {
  const app = makeApp({ as: ADMIN });
  const want = TYPES.map((t) => app.call('importSample', t).value.filename).sort();
  assert.deepStrictEqual(names(app), want, 'setup made them');
  // one is trashed, one renamed away, one emptied of its folder: the page looks again and restores each
  const f = folder(app);
  const trashed = f.getFilesByName('sample-staff.csv').next(); trashed.setTrashed(true);
  const moved = f.getFilesByName('sample-devices.csv').next(); moved.moveTo(app.gas.state.drive.root);
  assert.deepStrictEqual(names(app), ['sample-device-assignments.csv', 'sample-students.csv']);
  const list = app.call('importFiles').value;
  assert.deepStrictEqual(names(app), want, 'restored');
  assert.strictEqual(f.getFilesByName('sample-staff.csv').next().content, app.call('importSample', 'staff').value.text, 'restored from the same text the button downloads');
  // an admin's own file in the folder is left alone, and the samples are not offered to import
  f.createFile('june.csv', 'Serial,School\nX1234,NPS', 'text/csv');
  assert.deepStrictEqual(plain(app.call('importFiles').value.files.map((x) => x.name)), ['june.csv']);
  assert.strictEqual(list.files.length, 0);
  // a sample that is still there is not made again
  const before = names(app).length;
  app.call('importFiles');
  assert.strictEqual(names(app).length, before);
});

test('the setup function and the test copy\'s setup both make the samples', () => {
  const app = makeApp({ as: ADMIN, seed: false });
  app.as(app.gas.state.owner);
  assert.ok(app.call('setupSheet').value);
  assert.strictEqual(names(app).length, 4);
});

test('the help text names every column of every sample, and says which are needed', () => {
  const app = makeApp({ as: ADMIN });
  const info = app.call('importFiles').value.types;
  assert.deepStrictEqual(plain(info.map((t) => t.type)), TYPES);
  for (const t of info) {
    assert.ok(t.what.length > 20, t.type + ' says what it is for');
    assert.strictEqual(t.sample, app.call('importSample', t.type).value.filename);
    const norm = (x) => x.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
    const named = t.columns.map((c) => c.name).join(',').split(',').map(norm);
    const header = app.ctx.Import.parse(app.call('importSample', t.type).value.text)[0];
    header.forEach((h) => assert.ok(named.includes(norm(h)), t.type + ': the help names the column "' + h + '"'));
    assert.ok(t.columns.some((c) => c.need !== 'optional'), t.type + ' marks what is needed');
  }
  const assign = info.find((t) => t.type === 'assignments');
  assert.match(assign.columns.find((c) => c.name === 'Action').note, /assign.*replace.*add.*unassign.*skip/);
});

test('only admins may download a sample', () => {
  const app = makeApp({ as: TECH });
  assert.match(app.call('importSample', 'devices').error, /Only admins/);
});
