// Exports saved in Drive (T80, ADR-0005 rule 78): the folder sits outside the master record's folder and is named in the District
// settings; a file stays until someone trashes it; each save is one Log line; a technician opens their own files and a full file
// also opens for the care list; AI-safe files go in a separate folder; nothing is exported by itself; any technician may export a
// full file unless an admin switched that to admins only.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function copied(as) {
  const app = makeApp({ as: as || ADMIN });
  let clock = Date.parse('2026-12-10T02:00:00Z');
  app.ctx.now_ = () => new Date(clock += 50);
  runCopies(app);
  app.as(as || ADMIN);
  return app;
}
const filesIn = (folder) => { const out = []; const it = folder.getFiles(); while (it.hasNext()) out.push(it.next()); return out; };
const shares = (app) => plain(app.ctx.fakeData_().get('control', 'driveShares') || {});
const district = (app, key) => app.ctx.District.get().values[key];

test('the first save makes the exports folder outside the data folder, fills the District setting, and the file stays; a second one the same day keeps the first; nothing comes back to the page', () => {
  const app = copied();
  const docs = app.gas.state.drive.root.getFoldersByName('Docs').next();
  const a = app.call('exportTable', 'People', 'full', 'drive').value;
  assert.deepStrictEqual(Object.keys(a).sort(), ['filename', 'rows', 'saved'], 'no CSV text returned');
  assert.strictEqual(a.saved.folder, 'tech-inventory-exports');
  assert.match(a.filename, /^gansett-people-full-\d{4}-\d\d-\d\d\.csv$/);
  assert.ok(!docs.getFoldersByName('tech-inventory-exports').hasNext(), 'not next to the master record');
  const folder = app.gas.state.drive.root.getFoldersByName('tech-inventory-exports').next();
  assert.strictEqual(district(app, 'exportsFolder'), folder.getId(), 'the District setting now names it');
  const b = app.call('exportTable', 'People', 'full', 'drive').value;
  assert.strictEqual(b.filename, a.filename.replace('.csv', '-2.csv'));
  assert.strictEqual(app.gas.state.drive.root.getFoldersByName('tech-inventory-exports').next().getId(), folder.getId(), 'one folder, made once');
  const files = filesIn(folder);
  assert.strictEqual(files.length, 2);
  assert.ok(files[0].getBlob().getDataAsString().includes('aalbon34@nssk12.org'), 'full has the email');
  assert.strictEqual(files[0].getMimeType(), 'text/csv');
  assert.strictEqual(app.call('exportTable', 'Devices', 'ai').value.csv.split('\r\n')[0].startsWith('Serial,'), true, 'no "to": a download as before');
});

test('each save to Drive is one Log line naming who saved which file; a download writes none; the file is never trashed by the tool', () => {
  const app = copied();
  const before = app.rows('Log').length;
  app.call('exportTable', 'Devices', 'ai');
  app.call('exportLog', 'full');
  assert.strictEqual(app.rows('Log').length, before, 'a download is not a save');
  app.call('exportTable', 'Devices', 'ai', 'drive');
  const saved = app.rows('Log').filter((r) => r.action === 'Save an export in Drive');
  assert.strictEqual(saved.length, 1);
  assert.deepStrictEqual([saved[0].tech, saved[0].field, saved[0].system], [ADMIN, 'export saved', 'Setting']);
  assert.match(saved[0]['new'], /^gansett-devices-ai-safe-\d{4}-\d\d-\d\d\.csv \(AI-safe, \d+ rows\) in tech-inventory-exports-ai-safe$/);
  app.call('exportTable', 'Devices', 'ai', 'drive');
  app.call('exportLog', 'full', 'drive');
  assert.strictEqual(app.rows('Log').filter((r) => r.action === 'Save an export in Drive').length, 3, 'one line per save');
  // Nothing in the tool deletes or trashes an export: a week of nightly runs and new saves leave every file.
  const folders = ['tech-inventory-exports', 'tech-inventory-exports-ai-safe'].map((n) => app.gas.state.drive.root.getFoldersByName(n).next());
  const n = folders.reduce((k, f) => k + filesIn(f).length, 0);
  assert.strictEqual(n, 3);
  app.as(app.gas.state.owner);
  app.call('installTriggers');
  app.as(null);
  const nightly = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'nightly');
  for (let i = 0; i < 3; i++) { app.ctx.now_ = () => new Date(Date.parse('2027-01-10T02:00:00Z') + i * 86400000); app.ctx.nightly({ triggerUid: nightly.getUniqueId() }); }
  assert.strictEqual(folders.reduce((k, f) => k + filesIn(f).length, 0), 3, 'still there');
});

test('AI-safe files go in a separate folder, shared with every technician; full files go in the exports folder', () => {
  const app = copied();
  const ai = app.call('exportTable', 'Devices', 'ai', 'drive').value;
  const full = app.call('exportTable', 'Devices', 'full', 'drive').value;
  assert.strictEqual(ai.saved.folder, 'tech-inventory-exports-ai-safe');
  assert.strictEqual(full.saved.folder, 'tech-inventory-exports');
  const aiFolder = app.gas.state.drive.root.getFoldersByName('tech-inventory-exports-ai-safe').next();
  const techs = app.rows('Techs').map((t) => t.email);
  assert.deepStrictEqual(shares(app)[aiFolder.getId()].slice().sort(), techs.slice().sort(), 'every technician may read the AI-safe folder');
  assert.notStrictEqual(district(app, 'aiExportsFolder'), district(app, 'exportsFolder'));
  assert.strictEqual(district(app, 'aiExportsFolder'), aiFolder.getId());
});

test('a technician opens their own export; a full file also opens for the care list in the District settings; an AI-safe file does not', () => {
  const app = copied(TECH);
  const care = ['reader1@nssk12.org', 'reader2@nssk12.org'];
  app.as(ADMIN);
  assert.ok(app.call('saveDistrict', { exportViewers: 'Reader1@nssk12.org; reader2@nssk12.org, reader1@nssk12.org' }).value);
  assert.deepStrictEqual(plain(app.ctx.Exports.viewers()), care, 'lower case, no repeats');
  app.as(TECH);
  const full = app.call('exportLog', 'full', 'drive').value;
  const ai = app.call('exportLog', 'ai', 'drive').value;
  const file = (name) => Object.values(app.gas.state.drive.files).find((f) => f.name === name);
  const s = shares(app);
  assert.deepStrictEqual(s[file(full.filename).id], [TECH].concat(care));
  assert.deepStrictEqual(s[file(ai.filename).id], [TECH], 'AI-safe: only the person who saved it, besides the folder\'s own sharing');
  assert.strictEqual(full.saved.sharedWith, 3);
  assert.strictEqual(full.saved.shareProblem, '');
});

test('a share that Drive refuses still saves and logs the file, and says so in plain words', () => {
  const app = copied();
  app.ctx.FakeControl.fail({ system: 'drive', method: 'shareFile', status: 403 });
  const r = app.call('exportTable', 'Techs', 'full', 'drive').value;
  assert.match(r.saved.shareProblem, /saved, but Drive would not share it/);
  assert.strictEqual(r.saved.sharedWith, 0);
  assert.strictEqual(app.rows('Log').filter((x) => x.action === 'Save an export in Drive').length, 1);
});

test('the folders are named in the District settings: a given folder is used, a bad ID is refused with a plain message and no new folder; addresses are checked', () => {
  const app = copied();
  const mine = app.gas.state.drive.root.createFolder('Our exports');
  assert.ok(app.call('saveDistrict', { exportsFolder: 'https://drive.google.com/drive/folders/' + mine.getId() + '?usp=sharing' }).value);
  assert.strictEqual(district(app, 'exportsFolder'), mine.getId(), 'a pasted address gives the ID');
  const r = app.call('exportTable', 'Techs', 'full', 'drive').value;
  assert.strictEqual(r.saved.folder, 'Our exports');
  assert.strictEqual(filesIn(mine).length, 1);
  assert.ok(!app.gas.state.drive.root.getFoldersByName('tech-inventory-exports').hasNext(), 'no folder of the tool\'s own was made');
  assert.ok(app.call('saveDistrict', { exportsFolder: 'folder-that-is-not-there' }).value);
  assert.match(app.call('exportTable', 'Techs', 'full', 'drive').error, /cannot open the Exports folder named in Management/);
  assert.match(app.call('saveDistrict', { exportsFolder: 'x y' }).error, /Drive folder ID/);
  assert.match(app.call('saveDistrict', { exportViewers: 'not an address' }).error, /email addresses separated by commas/);
  assert.ok(app.call('saveDistrict', { exportViewers: '' }).value, 'blank is allowed');
  const st = app.call('districtState').value.fields.map((f) => f.key);
  assert.deepStrictEqual(st.filter((k) => /^(exportsFolder|aiExportsFolder|exportViewers)$/.test(k)), ['exportsFolder', 'aiExportsFolder', 'exportViewers']);
});

test('any technician may download or save a full export by default; an admin can switch it to admins only, and Management → Exports still says which', () => {
  const app = copied(TECH);
  assert.ok(app.call('exportLog', 'full').value.csv, 'open by default');
  assert.ok(app.call('exportLog', 'full', 'drive').value.saved);
  assert.strictEqual(plain(app.ctx.Exports.who()), 'technicians');
  assert.strictEqual(JSON.parse(app.ctx.doGet({ parameter: {} }).getContent().match(/var BOOT = (.*?);<\/script>/)[1]).fullExports, true);
  app.as(ADMIN).call('setExports', 'admins');
  app.as(TECH);
  assert.match(app.call('exportLog', 'full').error, /Only admins may export full files/);
  assert.match(app.call('exportLog', 'full', 'drive').error, /Only admins may export full files/);
  assert.ok(app.call('exportLog', 'ai', 'drive').value.saved, 'AI-safe stays open');
  assert.strictEqual(JSON.parse(app.ctx.doGet({ parameter: {} }).getContent().match(/var BOOT = (.*?);<\/script>/)[1]).fullExports, false);
  assert.match(app.call('exportTable', 'People', 'ai').error, /admin/i, 'Management\'s table exports are still admin pages');
});

test('there is no nightly export: the nightly run saves no file in either exports folder', () => {
  const app = copied();
  app.as(app.gas.state.owner);
  app.call('installTriggers');
  app.as(null);
  const nightly = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'nightly');
  app.ctx.nightly({ triggerUid: nightly.getUniqueId() });
  const root = app.gas.state.drive.root;
  assert.ok(!root.getFoldersByName('tech-inventory-exports').hasNext() && !root.getFoldersByName('tech-inventory-exports-ai-safe').hasNext(), 'nothing even made the folders');
  assert.ok(!/export/i.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Code.js'), 'utf8').split('function nightly(e)')[1].split('}\n')[0]), 'the nightly entry point names no export');
});
