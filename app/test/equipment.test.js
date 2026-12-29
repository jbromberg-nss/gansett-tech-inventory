// T63 (ADR-0005 rule 53): equipment is simple inventory (school and room), and an optional Wi-Fi MAC
// asks Meraki, read-only, for the client's hostname, which the page offers as the device's Name. The
// Name is a column of the Devices record (last, so an older copy only gains a header cell) and every
// path that touches the record keeps it: Add, Edit, Undo, delete and undelete, Import, Search, the full
// and AI-safe exports, the wide Log export.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';
const PRINTER = '02:f1:ee:00:00:01'; // fixtures: Meraki description NPS-LIB-PRINTER-01 and DHCP hostname HP-LJ-M404
const PANEL = '02:f1:ee:00:00:02';   // fixtures: no description, DHCP hostname ActivPanel-112
const NONAME = '02:f1:ee:00:00:03';  // fixtures: Meraki knows the MAC and nothing else
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 1000; };
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').filter((d) => d.serial === s);
  app.tx = (id) => app.rows('Log').filter((l) => l.txId === id);
  return app;
}
const add = (app, rec) => app.call('addDevice', Object.assign({ serial: 'FXEQ0001', school: 'NPS', role: 'equipment', room: '112' }, rec));

// --- where the hostname is kept ---------------------------------------------------------

test('Name is the last column of Devices and of Deleted_Devices, so an older copy only gains a header cell', () => {
  const app = fresh(ADMIN);
  const T = app.ctx.Schema.tabs;
  // Deliberate_Spare (rule 88) came after Name, in both tabs.
  assert.strictEqual(T.Devices[T.Devices.length - 2], 'Name');
  assert.strictEqual(T.Deleted_Devices[T.Deleted_Devices.length - 2], 'Name');
  // a copy set up before Name existed: the old headers, one column narrower, with a device row in it
  add(app, { name: 'Old printer' });
  const was = (tab, n) => { const sh = app.gas.book.getSheetByName(tab); sh.rows = sh.rows.map((r) => r.slice(0, n)); sh.maxCols = n; return sh; };
  const dev = was('Devices', T.Devices.length - 2);
  const gone = was('Deleted_Devices', T.Deleted_Devices.length - 2);
  app.gas.state.active = app.gas.state.owner;
  const r = app.call('setupSheet');
  assert.ok(r.value || !r.error, r.error);
  assert.strictEqual(dev.rows[0].join('|'), T.Devices.join('|'));
  assert.strictEqual(gone.rows[0].join('|'), T.Deleted_Devices.join('|'));
  assert.strictEqual(app.dev('FXEQ0001').room, '112', 'the rows kept their values; only the header cell was added');
  assert.strictEqual(app.dev('FXEQ0001').name, '', 'a row from before has no name');
});

// --- Add ---------------------------------------------------------------------------------

test('Add equipment: school and room are required, the MAC and the name are not', () => {
  const app = fresh();
  assert.match(add(app, { room: '' }).value.message, /room/i);
  assert.match(add(app, { room: '   ' }).value.message, /room/i);
  assert.match(add(app, { school: '' }).error, /Pick a school/);
  const bare = add(app, {}).value;
  assert.strictEqual(bare.ok, true, bare.message);
  assert.deepStrictEqual(plain(app.dev('FXEQ0001')), Object.assign(plain(app.dev('FXEQ0001')), { school: 'NPS', role: 'equipment', room: '112', mac: '', name: '', person: '', number: '' }));
  assert.strictEqual(bare.devices[0].gadmin, 'none', 'equipment is in no Google Admin');
});

test('Add equipment with a MAC and a name keeps both (the MAC in its canonical form); a MAC that is not 12 hex digits is refused', () => {
  const app = fresh();
  assert.match(add(app, { mac: 'zz' }).error, /12 hex digits/);
  const r = add(app, { mac: PRINTER.replace(/:/g, '-').toUpperCase(), name: '  NPS-LIB-PRINTER-01 ', model: 'HP LaserJet M404' }).value;
  assert.strictEqual(r.ok, true, r.message);
  const d = app.dev('FXEQ0001');
  assert.deepStrictEqual([d.mac, d.name, d.model], [PRINTER, 'NPS-LIB-PRINTER-01', 'HP LaserJet M404']);
  const log = app.tx(r.txId).filter((l) => l.field === 'name' || l.field === 'mac');
  assert.deepStrictEqual(plain(log.map((l) => [l.field, l.old, l.new])), [['mac', '', PRINTER], ['name', '', 'NPS-LIB-PRINTER-01']].sort((a, b) => app.ctx.Plan.RECORD_FIELDS.indexOf(a[0]) - app.ctx.Plan.RECORD_FIELDS.indexOf(b[0])));
});

test('a name is trimmed, kept on one line and cut at 80 characters', () => {
  const app = fresh();
  add(app, { name: 'Room 112\n  panel\t(north)' });
  assert.strictEqual(app.dev('FXEQ0001').name, 'Room 112 panel (north)');
  add(app, { serial: 'FXEQ0002', name: 'x'.repeat(200) });
  assert.strictEqual(app.dev('FXEQ0002').name.length, 80);
});

// --- Edit --------------------------------------------------------------------------------

test('Edit equipment: school, room, name and MAC in one transaction; a blank room is refused; the MAC may be cleared', () => {
  const app = fresh();
  add(app, { mac: PRINTER, name: 'NPS-LIB-PRINTER-01' });
  app.tick();
  assert.match(app.call('editDevice', 'FXEQ0001', { room: ' ' }, {}).value.message, /room/i);
  const r = app.call('editDevice', 'FXEQ0001', { school: 'NHS', room: 'Library', name: 'Library printer', mac: PANEL }, {}).value;
  assert.strictEqual(r.ok, true, r.message);
  const d = app.dev('FXEQ0001');
  assert.deepStrictEqual([d.school, d.room, d.name, d.mac], ['NHS', 'Library', 'Library printer', PANEL]);
  assert.deepStrictEqual(app.tx(r.txId).map((l) => l.field).sort(), ['mac', 'name', 'room', 'school']);
  assert.strictEqual(app.tx(r.txId)[0].action, 'Edit device');
  app.tick();
  const n = app.call('editDevice', 'FXEQ0001', { name: '' }, {}).value;
  assert.strictEqual(n.ok, true);
  assert.strictEqual(app.tx(n.txId)[0].action, 'Edit name');
  app.tick();
  assert.strictEqual(app.call('editDevice', 'FXEQ0001', { mac: '' }, {}).value.ok, true, 'nothing is required of the MAC');
  assert.deepStrictEqual([app.dev('FXEQ0001').name, app.dev('FXEQ0001').mac, app.dev('FXEQ0001').room], ['', '', 'Library']);
  assert.match(app.call('editDevice', 'FXEQ0001', { name: 'x'.repeat(81) }, {}).error, /too long/);
});

test('Undo of an edit puts the name and MAC back, and skips a field changed since', () => {
  const app = fresh();
  add(app, { mac: PRINTER, name: 'First name' });
  app.tick();
  const e = app.call('editDevice', 'FXEQ0001', { name: 'Second name', mac: PANEL }, {}).value;
  app.tick();
  const u = app.call('undoTransaction', e.txId).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.deepStrictEqual([app.dev('FXEQ0001').name, app.dev('FXEQ0001').mac], ['First name', PRINTER]);
  app.tick();
  const e2 = app.call('editDevice', 'FXEQ0001', { name: 'Third name' }, {}).value;
  app.tick();
  app.call('editDevice', 'FXEQ0001', { name: 'Fourth name' }, {});
  app.tick();
  const pre = app.call('undoPreview', e2.txId).value;
  assert.deepStrictEqual(plain(pre.devices[0].skipped.map((s) => s.field)), ['name']);
  assert.strictEqual(app.dev('FXEQ0001').name, 'Fourth name');
});

test('Undo of an Add removes the device; its name goes with it', () => {
  const app = fresh();
  const r = add(app, { name: 'Gone again' }).value;
  app.tick();
  assert.strictEqual(app.call('undoTransaction', r.txId).value.ok, true);
  assert.strictEqual(app.dev('FXEQ0001'), undefined);
});

// --- the Meraki lookup -------------------------------------------------------------------

test('a typed MAC asks Meraki read-only and offers the description as the name, else the DHCP hostname', () => {
  const app = fresh();
  const logBefore = app.rows('Log').length;
  const a = app.call('merakiClient', PRINTER.toUpperCase().replace(/:/g, '-')).value;
  assert.deepStrictEqual(plain([a.ok, a.seen, a.failed, a.mac, a.name, a.nameFrom, a.manufacturer, a.network]),
    [true, true, false, PRINTER, 'NPS-LIB-PRINTER-01', 'description', 'Hewlett Packard', 'NPS']);
  assert.ok(a.lastSeen && a.ssid, 'when and on which network it was seen');
  const b = app.call('merakiClient', PANEL).value;
  assert.deepStrictEqual(plain([b.seen, b.name, b.nameFrom]), [true, 'ActivPanel-112', 'dhcpHostname']);
  assert.strictEqual(app.rows('Log').length, logBefore, 'a lookup writes nothing');
});

test('Meraki knows the MAC but has no name: seen, nothing to offer; an unknown MAC is "not seen"; both leave the form saveable', () => {
  const app = fresh();
  const n = app.call('merakiClient', NONAME).value;
  assert.deepStrictEqual(plain([n.ok, n.seen, n.name, n.failed]), [true, true, '', false]);
  const u = app.call('merakiClient', '02:f1:00:00:00:99').value;
  assert.deepStrictEqual(plain([u.ok, u.seen, u.name, u.failed]), [true, false, '', false]);
  const r = add(app, { mac: '02:f1:00:00:00:99' }).value;
  assert.strictEqual(r.ok, true, 'a MAC Meraki has never seen is still saved');
});

test('Meraki not answering is said, not an error: the form can still be saved', () => {
  const app = fresh();
  app.ctx.FakeControl.fail({ system: 'meraki', method: 'searchClient', status: 'timeout' });
  const r = app.call('merakiClient', PRINTER).value;
  assert.deepStrictEqual(plain([r.ok, r.failed, r.seen, r.name]), [true, true, false, '']);
  assert.strictEqual(add(app, { mac: PRINTER }).value.ok, true);
});

test('the lookup refuses a typed value that is not a MAC, and only a signed-in technician may ask', () => {
  const app = fresh();
  assert.strictEqual(app.call('merakiClient', '02:f1:ee').value.ok, false);
  assert.match(app.call('merakiClient', '02:f1:ee').value.message, /12 hex digits/);
  assert.strictEqual(app.call('merakiClient', '').value.ok, false);
  assert.match(makeApp({ as: 'someone@example.com' }).call('merakiClient', PRINTER).error, /Not signed in as a tech/);
});

test('a name Meraki holds is tidied like a typed one before it is offered', () => {
  const app = fresh();
  const st = app.ctx.FakeStore.open();
  const key = PRINTER;
  const c = st.get('merakiClients', key);
  c.records[0].description = '  Library\u0007   printer\n#2 ' + 'z'.repeat(120);
  st.put('merakiClients', key, c);
  const a = app.call('merakiClient', PRINTER).value;
  assert.ok(a.name.startsWith('Library printer #2 z') && a.name.length === 80, a.name);
});

// --- Search ------------------------------------------------------------------------------

test('Search rows carry the device name, so a name finds the device', () => {
  const app = fresh();
  add(app, { name: 'Gym panel' });
  const row = app.call('searchList', 'NPS').value.devices.find((d) => d.serial === 'FXEQ0001');
  assert.strictEqual(row.deviceName, 'Gym panel');
  assert.strictEqual(row.kind, 'Equipment');
  const page = fs().readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
  assert.match(page, /d\.deviceName, d\.hostname/, 'the page searches the name with the other words');
  // a deleted piece of equipment is found by its name too (rule 22)
  app.tick();
  app.call('deleteDevice', 'FXEQ0001', 'e-waste');
  const gone = app.call('searchList', 'NPS').value.deleted.find((d) => d.serial === 'FXEQ0001');
  assert.strictEqual(gone.deviceName, 'Gym panel');
  assert.match(page, /d\.name, d\.deviceName, d\.reason/, 'the Deleted group searches the name too');
});
function fs() { return require('fs'); }

// --- exports -----------------------------------------------------------------------------

test('the full Devices export has the Name column; the AI-safe one holds only the shape of a name', () => {
  const app = fresh(ADMIN);
  const p = app.rows('People').find((x) => x.role === 'student');
  const full = (p.firstName + ' ' + p.lastName).trim();
  add(app, { name: full + '\'s printer' });
  const csv = app.call('exportTable', 'Devices', 'full').value.csv;
  const head = csv.split(/\r?\n/)[0].split(',');
  assert.strictEqual(head[head.length - 2], 'Name');
  assert.strictEqual(head[head.length - 1], 'Deliberate_Spare');
  assert.ok(csv.indexOf(full + '\'s printer') >= 0, 'the full file names the device');
  const ai = app.call('exportTable', 'Devices', 'ai').value.csv;
  assert.ok(ai.indexOf(full) < 0, 'no person\'s name in the AI-safe file');
  assert.ok(ai.indexOf('printer') < 0 && ai.indexOf(p.firstName) < 0 && ai.indexOf(p.lastName) < 0, 'not a word of the name');
  assert.ok(ai.indexOf('<text, ' + ((full + '\'s printer').length <= 20 ? 'up to 20' : '21 to 80') + ' chars>') >= 0, 'its shape stands in');
});

test('the wide Log export has Name old and new', () => {
  const app = fresh(ADMIN);
  add(app, { name: 'Gym panel' });
  app.tick();
  app.call('editDevice', 'FXEQ0001', { name: 'Gym panel 2' }, {});
  const csv = app.call('exportLog', 'full').value.csv;
  const head = csv.split(/\r?\n/)[0].split(',');
  assert.ok(head.indexOf('Name old') >= 0 && head.indexOf('Name new') >= 0, head.join());
  const line = csv.split(/\r?\n/).find((l) => /Edit name/.test(l));
  assert.ok(line.indexOf('Gym panel,Gym panel 2') >= 0, line);
  const cols = ['Device model', 'Role now', 'MAC old', 'MAC new'];
  cols.forEach((c) => assert.ok(head.indexOf(c) >= 0, c));
  assert.ok(head.indexOf('Name old') > head.indexOf('GAdmin deprovisioned new'), 'a new column goes last, so no existing column moves');
});

// --- delete and undelete -----------------------------------------------------------------

test('Deleting equipment keeps its name and MAC in Deleted_Devices; Undelete brings them back', () => {
  const app = fresh();
  add(app, { name: 'Gym panel', mac: PANEL });
  app.tick();
  const d = app.call('deleteDevice', 'FXEQ0001', 'e-waste').value;
  assert.strictEqual(d.ok, true, JSON.stringify(d));
  assert.deepStrictEqual([app.gone('FXEQ0001')[0].name, app.gone('FXEQ0001')[0].mac], ['Gym panel', PANEL]);
  const page = app.call('devicePage', 'FXEQ0001').value;
  assert.strictEqual(page.record.name, 'Gym panel');
  app.tick();
  assert.strictEqual(app.call('undeleteDevice', 'FXEQ0001').value.ok, true);
  assert.deepStrictEqual([app.dev('FXEQ0001').name, app.dev('FXEQ0001').mac], ['Gym panel', PANEL]);
  // and Undo of the delete
  app.tick();
  const d2 = app.call('deleteDevice', 'FXEQ0001', 'lost').value;
  app.tick();
  assert.strictEqual(app.call('undoTransaction', d2.txId).value.ok, true);
  assert.strictEqual(app.dev('FXEQ0001').name, 'Gym panel');
});

// --- Import ------------------------------------------------------------------------------

test('Import reads a Name column (also Hostname), keeps the MAC, and still needs a room for equipment', () => {
  const app = fresh(ADMIN);
  const csv = ['Serial,Model,School,Role,Room,MAC,Name', 'FXIMP001,HP LaserJet,NPS,equipment,Library,' + PRINTER + ',NPS-LIB-PRINTER-01',
    'FXIMP002,Promethean,NPS,equipment,,,Panel', 'FXIMP003,Epson,NES,equipment,Office,,'].join('\n');
  const p = app.call('previewImport', csv).value;
  assert.ok(p.ok, p.message);
  assert.deepStrictEqual(plain(p.rows.map((r) => r.status)), ['new', 'problem', 'new']);
  assert.match(p.rows[1].problem, /Room is required/);
  assert.strictEqual(p.rows[0].name, 'NPS-LIB-PRINTER-01');
  const blocked = app.call('runImport', csv, 'devices', {}).value;
  assert.strictEqual(blocked.ok, false, 'missing equipment room must hold back Import until decided');
  const r = app.call('runImport', csv, 'devices', { 3: { room: 'Gym' } }).value;
  assert.ok(r.ok, r.message);
  assert.deepStrictEqual([app.dev('FXIMP001').name, app.dev('FXIMP001').mac, app.dev('FXIMP002').room, app.dev('FXIMP002').name, app.dev('FXIMP003').name],
    ['NPS-LIB-PRINTER-01', PRINTER, 'Gym', 'Panel', '']);
  const alias = app.call('previewImport', 'Serial,School,Role,Room,Hostname\nFXIMP004,NPS,equipment,A1,ap-closet').value;
  assert.strictEqual(alias.rows[0].name, 'ap-closet');
});

// --- Bulk, Rollover: they do not touch the name -----------------------------------------

test('a bulk room change keeps the name and MAC of equipment', () => {
  const app = fresh(ADMIN);
  add(app, { name: 'Gym panel', mac: PANEL });
  app.tick();
  const plan = app.call('previewBulk', 'room', 'Gym', 'FXEQ0001').value;
  assert.ok(plan.ok, plan.message);
  const run = app.call('runBulk', 'room', 'Gym', 'FXEQ0001').value;
  assert.ok(run.ok, run.message);
  assert.deepStrictEqual([app.dev('FXEQ0001').room, app.dev('FXEQ0001').name, app.dev('FXEQ0001').mac], ['Gym', 'Gym panel', PANEL]);
});
