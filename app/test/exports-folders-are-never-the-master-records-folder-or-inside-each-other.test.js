// Drive passes a folder's readers down to everything inside it. So the AI-safe folder (read by every technician and by AI tools) and the
// folder of full files may not be the folder that holds the master record, sit inside it, or sit above it; and neither may hold or sit
// inside the other (review 3, M3 and M4). The one check runs when the District settings are saved, before an export is saved and
// before Save technician shares the AI-safe folder. F1 data only.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function world() {
  const app = makeApp({ as: ADMIN });
  runCopies(app);
  app.as(ADMIN);
  const D = app.ctx.DriveApp, root = app.gas.state.drive.root;
  const priv = (f) => { f.setSharing(D.Access.PRIVATE, D.Permission.NONE); return f; };
  app.folders = {
    data: root.getFoldersByName('Docs').next(),
    root,
    other: priv(root.createFolder('Somewhere else')),
    ai: priv(root.createFolder('AI safe'))
  };
  app.folders.aiSub = priv(app.folders.ai.createFolder('Full exports'));
  app.folders.dataSub = priv(app.folders.data.createFolder('Exports inside the data folder'));
  app.shares = () => plain(app.ctx.fakeData_().get('control', 'driveShares') || {});
  app.newStaff = () => { const t = app.rows('Techs').map((x) => x.email); return app.rows('People').find((p) => p.role === 'staff' && !t.includes(p.email)).email; };
  return app;
}

const REFUSED_DATA = /holds the master record/;

test('a folder setting that is, holds or sits inside the folder of the master record is refused when the settings are saved', () => {
  const app = world(), f = app.folders;
  [['the data folder itself', f.data], ['a folder above it (the whole Drive)', f.root], ['a folder inside it', f.dataSub]].forEach(([what, folder]) => {
    assert.match(app.call('saveDistrict', { aiExportsFolder: folder.getId() }).error, REFUSED_DATA, 'AI-safe folder: ' + what);
    assert.match(app.call('saveDistrict', { exportsFolder: folder.getId() }).error, REFUSED_DATA, 'folder of full files: ' + what);
    assert.match(app.call('previewDistrict', { aiExportsFolder: folder.getId() }).error, REFUSED_DATA, 'the preview says so too: ' + what);
  });
  assert.strictEqual(app.ctx.District.get().values.aiExportsFolder, '', 'nothing was saved');
  assert.ok(app.call('saveDistrict', { aiExportsFolder: f.other.getId() }).value, 'a folder of its own is fine');
});

test('neither exports folder may be inside the other, or the same', () => {
  const app = world(), f = app.folders;
  const both = (exp, ai) => app.call('saveDistrict', { exportsFolder: exp.getId(), aiExportsFolder: ai.getId() });
  assert.match(both(f.aiSub, f.ai).error, /neither inside the other/, 'full files inside the AI-safe folder');
  assert.match(both(f.ai, f.aiSub).error, /neither inside the other/, 'the AI-safe folder inside the full files');
  assert.match(both(f.ai, f.ai).error, /two different folders|two separate folders/, 'the same folder');
  assert.strictEqual(app.ctx.District.get().values.exportsFolder, '', 'nothing was saved');
  assert.ok(both(f.other, f.ai).value, 'two folders side by side are fine');
});

test('a setting typed into the District tab by hand is refused again when a file is saved', () => {
  const app = world(), f = app.folders;
  app.district({ exportsFolder: f.aiSub.getId(), aiExportsFolder: f.ai.getId() });
  app.as(TECH);
  const r = app.call('exportLog', 'full', 'drive');
  assert.match(r.error, /neither inside the other/);
  assert.ok(!Object.values(app.gas.state.drive.files).some((x) => x.folder === f.aiSub), 'no full file was written inside the AI-safe folder');
  app.as(ADMIN);
  app.district({ exportsFolder: f.other.getId(), aiExportsFolder: f.root.getId() });
  app.as(TECH);
  assert.match(app.call('exportLog', 'ai', 'drive').error, REFUSED_DATA, 'an AI-safe file is not saved in a folder above the master record');
});

test('Save technician shares the AI-safe folder only when the setting passes the same check', () => {
  const app = world(), f = app.folders, mail = app.newStaff();
  app.district({ aiExportsFolder: f.data.getId() });
  assert.ok(app.call('saveTech', mail, 'tech', 'NPS').value.ok, 'the technician is saved');
  assert.ok(!(app.shares()[f.data.getId()] || []).includes(mail), 'the folder with the master record was not shared with them');
  app.district({ aiExportsFolder: f.root.getId() });
  const second = app.rows('People').find((p) => p.role === 'staff' && p.email !== mail && !app.rows('Techs').some((t) => t.email === p.email)).email;
  assert.ok(app.call('saveTech', second, 'tech', 'NPS').value.ok);
  assert.ok(!(app.shares()[f.root.getId()] || []).includes(second), 'nor a folder above it');
  app.district({ aiExportsFolder: f.ai.getId() });
  const third = app.rows('People').find((p) => p.role === 'staff' && ![mail, second].includes(p.email) && !app.rows('Techs').some((t) => t.email === p.email)).email;
  assert.ok(app.call('saveTech', third, 'tech', 'NPS').value.ok);
  assert.ok((app.shares()[f.ai.getId()] || []).includes(third), 'a folder of its own is shared');
});
