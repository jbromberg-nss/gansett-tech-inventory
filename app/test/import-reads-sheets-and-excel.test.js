// Management → Import reads a Google Sheet dropped in the imports folder and an Excel (.xlsx) file as well as CSV, TSV and text
// (T80, ADR-0005 rule 77). It stays manual and previewed; the original file is never edited; an Excel file is read through a
// one-time conversion copy that is trashed after reading. The stand-in Drive serves cell grids from fixtures/drive-tables.json
// (no binary xlsx is kept in the repo).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const SHEET = 'application/vnd.google-apps.spreadsheet';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const plain = (x) => JSON.parse(JSON.stringify(x));

function setup() {
  const app = makeApp({ as: ADMIN });
  const docs = app.gas.state.drive.root.getFoldersByName('Docs').next();
  const imports = docs.getFoldersByName('tech-inventory-imports').next();
  const sheet = imports.createFile('F1 new devices (Google Sheet)', '', SHEET);
  const xlsx = imports.createFile('f1-new-devices.xlsx', 'PK-not-really-a-zip', XLSX);
  const csv = imports.createFile('plain.csv', 'Serial,School,Role\nFXPLAIN01,NPS,spare', 'text/csv');
  return { app, docs, imports, sheet, xlsx, csv };
}

test('the imports folder lists text files, a Google Sheet and an Excel file with their kind, and nothing else', () => {
  const { app, imports, sheet, xlsx, csv } = setup();
  imports.createFile('picture.png', 'no', 'image/png');
  imports.createFile('notes.docx', 'no', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const list = app.call('importFiles').value.files;
  const by = Object.fromEntries(list.map((f) => [f.id, f.kind]));
  assert.deepStrictEqual(plain(by), { [sheet.id]: 'sheet', [xlsx.id]: 'xlsx', [csv.id]: 'text' });
  assert.strictEqual(list.length, 3, 'a picture and a Word file are not listed');
});

test('a Google Sheet is read as its first tab and handed on as CSV text; the review is the same as for a CSV file', () => {
  const { app, sheet } = setup();
  const got = app.call('importFileText', sheet.id).value;
  assert.deepStrictEqual([got.name, got.kind, got.tab, got.tabs], ['F1 new devices (Google Sheet)', 'sheet', 'New devices', 2]);
  assert.strictEqual(got.text.split('\r\n')[0], 'Serial,Model,School,Role,Warranty end');
  assert.ok(got.text.includes('"Dell 3190, 2-in-1"'), 'a comma in a cell is quoted');
  const p = app.call('previewImport', got.text, 'devices').value;
  assert.ok(p.ok, p.message);
  assert.deepStrictEqual(plain(p.rows.map((r) => [r.serial, r.status, r.school, r.role])), [
    ['FXSHEET01', 'new', 'NPS', 'spare'], ['FXSHEET02', 'new', 'NHS', 'spare'], ['FXSHEET03', 'new', 'NPS', 'library loaner']]);
  assert.strictEqual(p.rows[2].model, 'Dell 3190, 2-in-1');
});

test('an Excel file is read the same way, through a one-time conversion copy; the original is not touched', () => {
  const { app, xlsx } = setup();
  const before = { name: xlsx.name, content: xlsx.content, updated: xlsx.updated.getTime(), trashed: xlsx.trashed, folder: xlsx.folder.id };
  const got = app.call('importFileText', xlsx.id).value;
  assert.deepStrictEqual([got.kind, got.tab, got.tabs], ['xlsx', 'Devices', 2]);
  const p = app.call('previewImport', got.text, 'devices').value;
  assert.deepStrictEqual(plain(p.rows.map((r) => [r.serial, r.status, r.role, r.room])), [
    ['FXXLSX001', 'new', 'kiosk', 'Front lobby'], ['FXXLSX002', 'new', 'spare', ''], ['FXXLSX003', 'new', 'spare', '']]);
  assert.deepStrictEqual({ name: xlsx.name, content: xlsx.content, updated: xlsx.updated.getTime(), trashed: xlsx.trashed, folder: xlsx.folder.id }, before, 'nothing written to the original');
  assert.deepStrictEqual(plain(app.ctx.fakeData_().get('control', 'driveConversions')), [{ of: xlsx.id, name: 'f1-new-devices.xlsx', trashed: true }]);
  assert.strictEqual(plain(app.call('importFiles').value.files.length), 3, 'the folder still lists the same files: no conversion copy was left in it');
});

test('a Google Sheet that holds its own cells (no fixture grid) is read as a real Sheet', () => {
  const { app, imports } = setup();
  const book = app.ctx.SpreadsheetApp.create('June packing list');
  book.getSheetByName('Sheet1').rows = [['Serial', 'School', 'Role'], ['FXHAND001', 'NHS', 'spare'], ['', '', ''], ['FXHAND002', 'NPS', 'spare']];
  app.gas.state.drive.files[book.getId()].moveTo(imports);
  const got = app.call('importFileText', book.getId()).value;
  const p = app.call('previewImport', got.text, 'devices').value;
  assert.deepStrictEqual(plain(p.rows.map((r) => r.serial)), ['FXHAND001', 'FXHAND002'], 'the blank row is skipped, as in a CSV file');
});

test('reading is manual: listing the folder reads no Sheet or Excel file, and the record and Log do not change until an admin runs the import', () => {
  const { app } = setup();
  const log = app.rows('Log').length, devices = app.rows('Devices').length;
  app.call('importFiles');
  app.call('importFiles');
  assert.ok(!app.ctx.fakeData_().get('control', 'driveConversions'), 'no file was opened by listing');
  assert.deepStrictEqual([app.rows('Log').length, app.rows('Devices').length], [log, devices]);
});

test('only a file in the imports folder is read: a Sheet or Excel file elsewhere in Drive is refused, and a non-admin cannot read any', () => {
  const { app, docs, sheet } = setup();
  const outside = docs.createFile('elsewhere.xlsx', 'PK', XLSX);
  assert.match(app.call('importFileText', outside.id).error, /not in the tech-inventory-imports folder/);
  assert.match(app.as(TECH).call('importFileText', sheet.id).error, /admin/i);
  assert.ok(!app.ctx.fakeData_().get('control', 'driveConversions'), 'nothing was converted');
});

test('an Excel file the stand-in cannot read, or one that is too big, is refused in plain words', () => {
  const { app, imports } = setup();
  const odd = imports.createFile('other.xlsx', 'PK', XLSX);
  assert.match(app.call('importFileText', odd.id).error, /^That file could not be read as an Excel file \(Drive answered 422\)\. Save it as a \.csv/);
  const big = imports.createFile('f1-new-devices.xlsx', 'x'.repeat(1000001), XLSX);
  assert.match(app.call('importFileText', big.id).error, /over 1 MB/);
});

test('a Drive outage while reading a Sheet is a plain message that suggests a CSV, and nothing is changed', () => {
  const { app, sheet } = setup();
  app.ctx.FakeControl.fail({ system: 'drive', method: 'readTable', status: 'timeout' });
  assert.match(app.call('importFileText', sheet.id).error, /could not be read as a Google Sheet \(Drive did not answer\)\. Save it as a \.csv/);
  assert.strictEqual(app.rows('Log').length, 0);
});

test('importing from a Sheet or an Excel file moves the file to imported/ like any file, renamed with the date, type and technician, and the Log names it', () => {
  for (const which of ['sheet', 'xlsx']) {
    const s = setup();
    const f = s[which];
    const got = s.app.call('importFileText', f.id).value;
    const r = s.app.call('runImport', got.text, 'devices', {}, { id: f.id, name: got.name }).value;
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(r.file && /^tech-inventory-imports\/imported$/.test(r.file.folder), 'moved');
    assert.match(r.file.name, new RegExp('^\\d{4}-\\d\\d-\\d\\d devices \\(sdomenicali\\) ' + got.name.replace(/[().]/g, '\\$&') + '$'));
    assert.strictEqual(s.app.rows('Devices').filter((d) => /^FX(SHEET|XLSX)/.test(d.serial)).length, which === 'sheet' ? 3 : 3);
    assert.ok(s.app.rows('Log').some((l) => l.field === 'imported file' && l.old === got.name), 'the Log names the file');
    assert.ok(!plain(s.app.call('importFiles').value.files).some((x) => x.id === f.id), 'it left the folder');
  }
});

// --- the real layer, against a recording UrlFetchApp ------------------------------------------------------

function real(answer) {
  const app = makeApp({ seed: false, props: { SERVICES: 'real' } });
  const sent = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => {
    sent.push({ url, method: req.method, body: req.payload ? JSON.parse(req.payload) : undefined });
    const [code, body] = answer(url, req, sent.length);
    return { getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)), getHeaders: () => ({}) };
  } };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  return { S: app.ctx.Services, sent };
}
const route = (meta, sheets, values, extra) => (url, req) => {
  if (req.method === 'POST' && /\/copy\?/.test(url)) return [200, { id: 'copy-1' }];
  if (req.method === 'PATCH') return [200, {}];
  if (/\/drive\/v3\/files\/[^/?]+\?/.test(url) && req.method === 'GET') return [200, meta];
  if (/\/values\//.test(url)) return [200, values];
  if (/sheets\.googleapis\.com\/v4\/spreadsheets\/[^/?]+\?/.test(url)) return [200, sheets];
  return (extra && extra(url, req)) || [500, {}];
};

test('real Drive: a Google Sheet is read with two GETs and a values call, cells as shown, and nothing is written', () => {
  const { S, sent } = real(route({ id: 'S1', name: 'June list', mimeType: SHEET, trashed: false },
    { sheets: [{ properties: { title: 'Second', index: 1 } }, { properties: { title: "Tom's tab", index: 0 } }] },
    { values: [['Serial', 'Warranty end'], ['5CD1', '6/30/2029']] }));
  const t = S.drive().readTable('S1');
  assert.deepStrictEqual(plain(t), { name: 'June list', kind: 'sheet', tab: "Tom's tab", tabs: 2, rows: [['Serial', 'Warranty end'], ['5CD1', '6/30/2029']] });
  assert.ok(sent.every((r) => r.method === 'GET'), 'reads only');
  const v = sent[sent.length - 1].url;
  assert.ok(decodeURIComponent(v).includes("values/'Tom''s tab'") && v.includes('valueRenderOption=FORMATTED_VALUE'), v);
});

test('real Drive: an Excel file is converted by a copy made in the tool account\'s root, read, and the copy trashed; the original gets no write', () => {
  const { S, sent } = real(route({ id: 'X1', name: 'list.xlsx', mimeType: XLSX, trashed: false },
    { sheets: [{ properties: { title: 'Devices', index: 0 } }] }, { values: [['Serial'], ['5CD2']] }));
  const t = S.drive().readTable('X1');
  assert.deepStrictEqual([t.kind, t.name, t.tab, plain(t.rows)], ['xlsx', 'list.xlsx', 'Devices', [['Serial'], ['5CD2']]]);
  const copy = sent.find((r) => r.method === 'POST');
  assert.match(copy.url, /\/drive\/v3\/files\/X1\/copy\?/);
  assert.deepStrictEqual(plain(copy.body), { name: 'Conversion copy of an import (trashed after reading)', mimeType: SHEET, parents: ['root'] });
  const trash = sent.filter((r) => r.method === 'PATCH');
  assert.strictEqual(trash.length, 1);
  assert.match(trash[0].url, /\/drive\/v3\/files\/copy-1\?/);
  assert.deepStrictEqual(plain(trash[0].body), { trashed: true });
  assert.ok(sent.slice(sent.indexOf(copy)).every((r) => !/\/files\/X1(\?|$)/.test(r.url) || r === copy), 'the original is read once, before the copy, and never written');
  assert.ok(!sent.some((r) => r.method === 'PATCH' && /\/X1/.test(r.url)) && !sent.some((r) => r.method === 'DELETE' || r.method === 'PUT'));
  assert.ok(sent.filter((r) => /values|spreadsheets/.test(r.url)).every((r) => /copy-1/.test(r.url)), 'cells are read from the copy');
});

test('real Drive: the conversion copy is trashed even when reading it fails, and a failed trash is reported, not hidden', () => {
  const failing = real(route({ id: 'X1', name: 'list.xlsx', mimeType: XLSX, trashed: false }, {}, {}, (url) => (/copy-1\?fields/.test(url) ? [500, {}] : null)));
  assert.throws(() => failing.S.drive().readTable('X1'));
  assert.strictEqual(failing.sent.filter((r) => r.method === 'PATCH').length, 1, 'the copy is trashed on the way out');
  const stuck = real((url, req) => {
    if (req.method === 'PATCH') return [403, { error: { status: 'PERMISSION_DENIED' } }];
    return route({ id: 'X1', name: 'list.xlsx', mimeType: XLSX, trashed: false }, { sheets: [{ properties: { title: 'A', index: 0 } }] }, { values: [['Serial']] })(url, req);
  });
  assert.strictEqual(stuck.S.drive().readTable('X1').trashFailed, true);
});

test('real Drive: a file that is neither a Sheet nor an Excel file, or is in the trash, is refused; shareFile adds viewers without an email', () => {
  const pic = real(route({ id: 'P1', name: 'a.png', mimeType: 'image/png', trashed: false }, {}, {}));
  assert.throws(() => pic.S.drive().readTable('P1'), (e) => e.status === 415);
  assert.ok(!pic.sent.some((r) => r.method !== 'GET'));
  const gone = real(route({ id: 'G1', name: 'g.xlsx', mimeType: XLSX, trashed: true }, {}, {}));
  assert.throws(() => gone.S.drive().readTable('G1'), (e) => e.status === 404);
  const share = real(() => [200, {}]);
  const r = share.S.drive().shareFile('F9', ['A@nssk12.org', 'a@nssk12.org', '', 'b@nssk12.org']);
  assert.deepStrictEqual(plain(r), { shared: ['a@nssk12.org', 'b@nssk12.org'], failed: [] });
  assert.strictEqual(share.sent.length, 2);
  assert.ok(share.sent.every((q) => q.method === 'POST' && /\/files\/F9\/permissions\?sendNotificationEmail=false/.test(q.url)));
  assert.deepStrictEqual(plain(share.sent[0].body), { type: 'user', role: 'reader', emailAddress: 'a@nssk12.org' });
});
