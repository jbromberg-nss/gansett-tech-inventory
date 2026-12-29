// Who can open what the tool puts in Drive (review 2, M2, M3, m1). A full export names students and staff, an archive is the whole master
// record: neither may reach anyone outside the district, whatever the domain's default sharing is, and the folder that holds AI-safe files
// is never the one that holds full files.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const shares = (app) => plain(app.ctx.fakeData_().get('control', 'driveShares') || {});
const clearCache = (app) => Object.keys(app.gas.state.cache).forEach((k) => { delete app.gas.state.cache[k]; });

function copied(opts) {
  const app = makeApp(Object.assign({ as: ADMIN }, opts || {}));
  if (opts && opts.seed === false) return app;
  runCopies(app);
  app.as(ADMIN);
  return app;
}

test('an address outside the email domain is refused as a viewer of named exports, whole list or part of it', () => {
  const app = copied();
  [['someone@example.com', /addresses at nssk12\.org/], ['reader1@nssk12.org, someone@example.com', /never shared outside the district/], ['reader1@nssk12.org.example.com', /nssk12\.org/]].forEach(([v, re]) => {
    assert.match(app.call('saveDistrict', { exportViewers: v }).error, re, v);
    assert.match(app.call('previewDistrict', { exportViewers: v }).error, re, v);
  });
  assert.strictEqual(app.ctx.District.get().values.exportViewers, '', 'nothing was saved');
  assert.ok(app.call('saveDistrict', { exportViewers: 'Reader1@nssk12.org' }).value, 'a district address is fine');
});

test('an outside address that got into the District tab by hand is never shared with', () => {
  const app = copied();
  app.call('saveDistrict', { exportViewers: 'reader1@nssk12.org' });
  app.book.tab('District').find((r) => r[0] === 'Who may open named exports')[1] = 'reader1@nssk12.org, someone@example.com';
  clearCache(app);
  assert.deepStrictEqual(plain(app.ctx.Exports.viewers()), ['reader1@nssk12.org'], 'the outside address is left out');
  app.as(TECH);
  const f = app.call('exportLog', 'full', 'drive').value;
  const file = Object.values(app.gas.state.drive.files).find((x) => x.name === f.filename);
  assert.deepStrictEqual(shares(app)[file.id], [TECH, 'reader1@nssk12.org']);
});

test('a file or folder the tool makes in Drive is private even where the domain shares new files by link', () => {
  const app = copied({ seed: false });
  app.gas.state.driveDefaultAccess = 'DOMAIN_WITH_LINK'; // what a domain with default link sharing does to every new item
  const before = new Set(Object.keys(app.gas.state.drive.files).concat(Object.keys(app.gas.state.drive.folders)));
  app.seed();
  runCopies(app);
  app.as(ADMIN);
  app.call('archiveNow'); // a copy of the whole master record
  app.ctx.Import.ensureSamples();
  app.call('exportLog', 'full', 'drive');
  app.call('exportTable', 'People', 'ai', 'drive');
  const made = Object.values(app.gas.state.drive.files).concat(Object.values(app.gas.state.drive.folders)).filter((x) => !before.has(x.id));
  const names = made.map((x) => x.name);
  ['tech-inventory-archives', 'tech-inventory-imports', 'imported', 'tech-inventory-exports', 'tech-inventory-exports-ai-safe'].forEach((n) => assert.ok(names.includes(n), n + ' was made'));
  assert.ok(names.some((n) => /^Inventory \d{4}-/.test(n)), 'an archive copy was made');
  assert.ok(names.some((n) => /^gansett-log-full-/.test(n)) && names.some((n) => /^gansett-people-ai-safe-/.test(n)), 'both exports were made');
  const open = made.filter((x) => !(x.access === 'PRIVATE' && x.sharingSet)).map((x) => x.name + ' (' + x.access + ')');
  assert.deepStrictEqual(open, [], 'made without private sharing set');
});

test('a named folder that anyone with the link or the whole domain can open is refused, and nothing is saved in it', () => {
  const app = copied();
  const A = app.ctx.DriveApp.Access;
  [A.ANYONE, A.ANYONE_WITH_LINK, A.DOMAIN, A.DOMAIN_WITH_LINK].forEach((access) => {
    const f = app.gas.state.drive.root.createFolder('Wide ' + access);
    f.setSharing(access, app.ctx.DriveApp.Permission.VIEW);
    assert.ok(app.call('saveDistrict', { exportsFolder: f.getId() }).value);
    const r = app.call('exportTable', 'Techs', 'full', 'drive');
    assert.match(r.error, /opened through a link or by the whole domain/, access);
    assert.strictEqual(app.rows('Log').filter((x) => x.action === 'Save an export in Drive').length, 0, access + ': no save was logged');
    assert.strictEqual([...(function* () { const it = f.getFiles(); while (it.hasNext()) yield it.next(); })()].length, 0, access + ': no file was made');
  });
  const ai = app.gas.state.drive.root.createFolder('Wide AI');
  ai.setSharing(A.DOMAIN, app.ctx.DriveApp.Permission.VIEW);
  app.call('saveDistrict', { exportsFolder: '', aiExportsFolder: ai.getId() });
  assert.match(app.call('exportTable', 'Techs', 'ai', 'drive').error, /AI-safe exports folder named in Management.*opened through a link/);
  const ok = app.gas.state.drive.root.createFolder('Shared by name');
  ok.setSharing(A.PRIVATE, app.ctx.DriveApp.Permission.NONE);
  app.call('saveDistrict', { exportsFolder: ok.getId(), aiExportsFolder: '' });
  assert.ok(app.call('exportTable', 'Techs', 'full', 'drive').value.saved, 'a private folder (shared with named people) is used');
});

test('the folder that holds the master record is refused as an exports folder', () => {
  const app = copied();
  const data = app.gas.state.drive.root.getFoldersByName('Docs').next();
  assert.match(app.call('saveDistrict', { exportsFolder: data.getId() }).error, /holds the master record/, 'refused when the setting is saved');
  app.district({ exportsFolder: data.getId() }); // typed into the District tab by hand: refused again at the export
  assert.match(app.call('exportLog', 'full', 'drive').error, /holds the master record/);
});

test('when Drive will not make a new export private, it is not kept and nothing is logged as saved', () => {
  const app = copied();
  const mine = app.gas.state.drive.root.createFolder('Our exports');
  const make = mine.createFile;
  mine.createFile = function () { const f = make.apply(this, arguments); f.setSharing = () => { throw new Error('Action not allowed'); }; return f; };
  app.call('saveDistrict', { exportsFolder: mine.getId() });
  const r = app.call('exportLog', 'full', 'drive');
  assert.match(r.error, /would not make the new file private, so the tool did not keep it/);
  const left = Object.values(app.gas.state.drive.files).filter((x) => x.folder === mine && !x.trashed);
  assert.strictEqual(left.length, 0, 'the file was trashed');
  assert.strictEqual(app.rows('Log').filter((x) => x.action === 'Save an export in Drive').length, 0);
});

test('the Exports folder and the AI-safe exports folder cannot be one folder', () => {
  const app = copied();
  const f = app.gas.state.drive.root.createFolder('shared-exports');
  const bad = app.call('saveDistrict', { exportsFolder: f.getId(), aiExportsFolder: f.getId() });
  assert.match(bad.error, /two different folders/);
  assert.match(app.call('previewDistrict', { exportsFolder: f.getId(), aiExportsFolder: f.getId() }).error, /two different folders/);
  assert.strictEqual(app.ctx.District.get().values.exportsFolder, '', 'nothing was saved');
  // the same ID written into the tab by hand is refused where a file would be saved
  app.call('saveDistrict', { exportsFolder: f.getId() });
  app.book.tab('District').find((r) => r[0] === 'AI-safe exports folder')[1] = f.getId();
  clearCache(app);
  assert.match(app.call('exportLog', 'full', 'drive').error, /are the same folder, so nothing was saved/);
  assert.match(app.call('exportLog', 'ai', 'drive').error, /are the same folder, so nothing was saved/);
  assert.strictEqual(Object.values(app.gas.state.drive.files).filter((x) => x.folder === f).length, 0, 'no file in it');
});
