// Local preview: serves the real Index.html through the real doGet, with the
// fake services and a fake master record seeded from the F1 fixtures behind
// a google.script.run shim. No dependencies.
//
//   node app/preview/server.js [--port 8787] [--as astella@nssk12.org] [--sample]
//   node app/preview/server.js --fixtures <dir> --district <file> --as <email> [--showcase]
//
// With real-data/fixtures and real-data/district.json on this computer
// (gitignored), it serves those, with a District settings sheet holding the
// district's values; --sample, or no such files, serves the committed sample.
//
// --fixtures <dir> serves a folder built by fixtures/generate.js (for example with another email domain, for
// screenshots); --district names the matching district values file. --showcase adds a few days of made-up
// activity (notes, a room, a reassignment, three deleted devices, a kiosk edited by hand in Google Admin, a class cart in Room 204) so the Log, device history and
// Deleted group have something to show. Not for the self-test, which counts on a quiet Log.
//
// Then open http://localhost:8787/ (add ?q=FXVM0SD to open one record).
// State lives in memory and resets when the server restarts.
'use strict';

const http = require('http');
const { makeApp, publicFunctions, runCopies, playNights, fixtures } = require('../local/app');

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; };
const PORT = Number(opt('port', 8787));
const AS = opt('as', 'astella@nssk12.org'); // Andrea Stella, NPS tech (fixtures/f1-staff.csv)

const FIXDIR = opt('fixtures', null);
const SET = FIXDIR ? { real: true, dir: require('path').resolve(FIXDIR), district: JSON.parse(require('fs').readFileSync(require('path').resolve(opt('district')), 'utf8')) }
  : args.includes('--sample') ? { real: false } : fixtures.pick();

// Seed the nightly copies, then a week of nights so Audit has usage history for swaps.
const made = makeApp({ as: AS, fixtures: SET.real ? SET.dir : undefined });
if (SET.real) made.district(SET.district);
const app = playNights(runCopies(made), 7);
// One former user (T48): Google Admin stops listing one F1 student who has a device, and the next nightly People copy
// moves them to Former_People, so Search, the device page, Audit and the exports show "Zsolt Baumgartner (former)".
if (!SET.real || FIXDIR) {
  const gadmin = app.ctx.Services.gadmin(), listUsers = gadmin.listUsers;
  gadmin.listUsers = function (o) { const r = listUsers.call(gadmin, o); r.users = r.users.filter((u) => u.primaryEmail !== 'zbaumgartner34@' + (FIXDIR ? SET.district.emailDomain : 'nssk12.org')); return r; };
  app.ctx.FakeControl.playDays(1);
  runCopies(app, ['people']);
  gadmin.listUsers = listUsers;
}
// A sample file in the imports folder (next to the master record), so Management → Import has one to pick.
app.gas.state.drive.root.getFoldersByName('Docs').next().getFoldersByName('tech-inventory-imports').next()  // made by setupSheet
  .createFile('new-devices-sample.csv', 'Serial,Model,School,Role\n5CDFOLDER1,Dell 3120,NPS,Spare\n5CDFOLDER2,Dell 3120,NHS,Spare', 'text/csv');
app.gas.state.echo = true; // after the copies, so their log lines stay quiet
const callable = new Set(publicFunctions(app.ctx).filter((f) => f !== 'doGet'));

// The browser half of google.script.run: same chaining API, one POST per call.
const SHIM = `<script>
window.google = { script: {
  run: (function make(ok, fail) {
    return new Proxy({}, { get: function (_, name) {
      if (name === 'withSuccessHandler') return function (f) { return make(f, fail); };
      if (name === 'withFailureHandler') return function (f) { return make(ok, f); };
      if (name === 'withUserObject') return function () { return make(ok, fail); };
      return function () {
        fetch('/run/' + encodeURIComponent(name), { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Array.prototype.slice.call(arguments)) })
          .then(function (r) { return r.json(); })
          .then(function (res) {
            if (res.ok) { if (ok) ok(res.value); } else if (fail) { var e = new Error(res.message); e.name = 'ScriptError'; fail(e); }
          }, function (e) { if (fail) fail(e); });
      };
    } });
  })(null, null)
} };
</script>`;

// The self-test removes old Log rows (Management > Archive, T45), so the first self-test page load
// finds four from 2012 at the end of the Log: older than any cutoff, and out of order with the rest.
let oldLogSeeded = false;
function seedOldLog() {
  const row = (i) => ({ tab: 'Log', record: { txId: 'tx-old-' + i, when: '2012-03-0' + i + 'T10:00:00.000Z', tech: AS, action: 'Old test entry', serial: 'FXOLD00' + i, person: '', system: 'Record', field: 'room', old: '', 'new': 'Old room ' + i, result: 'done' } });
  app.ctx.Store.commit({ appends: [1, 2, 3, 4].map(row) });
}

// --showcase: a little made-up activity, done through the page's own functions as two technicians.
if (args.includes('--showcase')) {
  if (!oldLogSeeded) { oldLogSeeded = true; seedOldLog(); }
  const domain = SET.district ? SET.district.emailDomain : 'nssk12.org';
  const call = (as, name, ...a) => { app.as(as); const r = app.call(name, ...a); if ('error' in r) throw new Error(name + ': ' + r.error); return r.value; };
  const tech = 'astella@' + domain, admin = AS;
  const nps = call(tech, 'searchList', 'NPS').devices;
  call(tech, 'setDeviceNotes', 'FXVM0SD', 'Screen protector fitted at the start of term.');
  call(admin, 'editDevice', 'FXVM0SD', { room: 'Room 204' });
  call(tech, 'setDeviceNotes', 'FX2NH8K', 'Charger replaced in October.');
  const spare = nps.filter((d) => d.role === 'spare' && !d.person)[0];
  if (spare) call(tech, 'assignDevice', spare.serial, 'mchilton33@' + domain);
  const pro = nps.filter((d) => d.role === 'assigned' && d.model === 'Dell Pro 14 Plus PB14250');
  call(admin, 'deleteDevice', pro[0].serial, 'broken: dropped, screen and board damaged', { warrantyOk: true });
  call(admin, 'deleteDevice', pro[1].serial, 'lost: not returned at the end of term', { warrantyOk: true });
  call(tech, 'deleteDevice', pro[2].serial, 'e-waste: pickup 2026-12', { warrantyOk: true });
  // One kiosk changed by hand in Google Admin (OU, location, Asset ID) and with no room, so its device page
  // shows "differs" beside those fields and "Needed" for the room.
  const kiosk = nps.filter((d) => d.role === 'kiosk' && d.kind === 'ChromeOS' && !d.room && d.model === 'ASUS Chromebox 5')[0];
  const fake = app.ctx.fakeData_(), g = fake.get('gadminDevices', kiosk.serial);
  Object.assign(g, { orgUnitPath: '/NPS/Students/Displays', annotatedLocation: 'Library cart', annotatedAssetId: 'K9' });
  fake.put('gadminDevices', kiosk.serial, g);
  // A class cart: laptops whose Audit findings differ (one device per kind of finding), plus a few with none, all set to
  // Room 204 straight in the record (so the Log keeps its few showcase entries). A Search for "room 204" then shows
  // several rows with different Audit marks.
  const audit = call(tech, 'auditList', 'NPS');
  const finding = Object.fromEntries(audit.findings.map((f) => [f.id, f]));
  const laptop = Object.fromEntries(nps.filter((d) => d.role === 'assigned' && d.kind === 'ChromeOS').map((d) => [d.serial, d]));
  const kinds = new Set(), cart = [];
  Object.keys(audit.marks).filter((s) => laptop[s]).forEach((s) => {
    const k = finding[audit.marks[s][0]].check;
    if (!kinds.has(k)) { kinds.add(k); cart.push(s); }
  });
  nps.filter((d) => laptop[d.serial] && !audit.marks[d.serial] && !d.room).slice(0, 3).forEach((d) => cart.push(d.serial));
  app.ctx.Store.commit({ updates: app.ctx.Store.read('Devices').filter((r) => cart.includes(r.serial)).map((r) => ({ tab: 'Devices', row: r._row, record: Object.assign({}, r, { room: 'Room 204' }) })) });
  app.as(admin);
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/') {
    const parameter = Object.fromEntries(url.searchParams);
    if (parameter.selftest && !oldLogSeeded) { oldLogSeeded = true; seedOldLog(); }
    const html = app.ctx.doGet({ parameter }).getContent();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    // ?selftest=1 adds preview/selftest.js, which clicks through the page and
    // writes the results into <pre id="selftest"> (read with --dump-dom).
    const extra = parameter.selftest ? '<script>' + require('fs').readFileSync(require('path').join(__dirname, 'selftest.js'), 'utf8') + '</script>' : '';
    res.end(html.replace('<head>', () => '<head>' + SHIM + extra)); // a function: the script has $$ in it
    return;
  }
  const m = /^\/run\/([A-Za-z0-9]+)$/.exec(url.pathname);
  if (req.method === 'POST' && m) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let out;
      if (!callable.has(m[1])) {
        out = { ok: false, message: 'Not a page function.' };
      } else {
        const r = app.call(m[1], ...JSON.parse(body || '[]'));
        out = 'error' in r ? { ok: false, message: r.error } : { ok: true, value: r.value };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log('Preview on http://localhost:' + PORT + '/ as ' + AS + ' (fake services, F1 fixtures, ' + (FIXDIR ? 'fixtures from ' + FIXDIR : SET.real ? 'district values from real-data/' : 'sample district values') + '). Ctrl+C stops it.');
});
