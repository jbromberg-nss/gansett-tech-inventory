// Rule 78: AI-safe files go in a folder every technician can read. The folder is shared with the technicians who exist when it is made;
// one added afterwards (Management → Technicians) must be shared with too, or the AI-safe export they save is a folder they cannot open.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const NEW = 'newtech@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function copied() {
  const app = makeApp({ as: ADMIN });
  let clock = Date.parse('2026-12-10T02:00:00Z');
  app.ctx.now_ = () => new Date(clock += 50);
  runCopies(app);
  app.as(ADMIN);
  return app;
}
const shares = (app) => plain(app.ctx.fakeData_().get('control', 'driveShares') || {});
const aiFolder = (app) => app.ctx.District.get().values.aiExportsFolder;

test('a technician added after the AI-safe folder was made is shared with it, read-only, once; changing them later shares nothing more', () => {
  const app = copied();
  app.call('exportTable', 'Devices', 'ai', 'drive');
  const id = aiFolder(app);
  assert.ok(id, 'the AI-safe folder exists');
  assert.ok(!shares(app)[id].includes(NEW));
  assert.strictEqual(app.call('saveTech', NEW, 'tech', 'NPS').value.ok, true);
  assert.ok(shares(app)[id].includes(NEW), 'the new technician can read the AI-safe folder');
  assert.strictEqual(shares(app)[id].filter((e) => e === NEW).length, 1);
  const before = shares(app)[id].length;
  app.call('saveTech', NEW, 'tech', 'NPS NHS');
  assert.strictEqual(shares(app)[id].length, before, 'a change to an existing technician shares nothing');
});

test('before any AI-safe folder exists nothing is shared and the save is not held up; the folder made later includes them', () => {
  const app = copied();
  assert.ok(!aiFolder(app));
  const r = app.call('saveTech', NEW, 'tech', 'NPS').value;
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(Object.keys(shares(app)), []);
  app.call('exportTable', 'Devices', 'ai', 'drive');
  assert.ok(shares(app)[aiFolder(app)].includes(NEW));
});

test('when Drive refuses the share the technician is still saved, with one warn line that names no one', () => {
  const app = copied();
  app.call('exportTable', 'Devices', 'ai', 'drive');
  const real = app.ctx.Services.drive;
  app.ctx.Services.drive = () => ({ shareFile: () => { const e = new Error('no'); e.status = 403; throw e; } });
  const r = app.call('saveTech', NEW, 'tech', 'NPS').value;
  app.ctx.Services.drive = real;
  assert.strictEqual(r.ok, true);
  assert.ok(app.rows('Techs').some((t) => t.email === NEW), 'saved');
  const warn = app.rows('Debug_Log').filter((x) => /AI-safe folder with a new technician failed/.test(x.message || x.text || JSON.stringify(x)));
  assert.strictEqual(warn.length, 1);
  assert.ok(!JSON.stringify(warn).includes('newtech'), 'no name in the line');
});
