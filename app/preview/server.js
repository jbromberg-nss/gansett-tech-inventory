// Local preview: serves the real Index.html through the real doGet, with the
// fake services and a fake master record seeded from the F1 fixtures behind
// a google.script.run shim. No dependencies.
//
//   node app/preview/server.js [--port 8787] [--host 127.0.0.1] [--as astella@nssk12.org] [--sample]
//   node app/preview/server.js --fixtures <dir> --district <file> --as <email> [--showcase]
//   node app/preview/server.js --today 2027-09-02   (the page runs on that day: Management → Rollover in September)
//
// With real-data/fixtures and real-data/district.json on this computer
// (gitignored), it serves those, with a District settings sheet holding the
// district's values; --sample, or no such files, serves the committed sample.
//
// --fixtures <dir> serves a folder built by fixtures/generate.js (for example with another email domain, for
// screenshots); --district names the matching district values file. --showcase adds a few days of made-up
// activity (notes, a warranty date, a reassignment, three deleted devices, a kiosk edited by hand in Google Admin, a class cart named Cart 204) so the Log, device history and
// Deleted group have something to show. Not for the self-test, which counts on a quiet Log.
//
// Then open http://localhost:8787/ (add ?q=FXVM0SD to open one record; ?as=<email> signs the preview in as that technician).
// State lives in memory and resets when the server restarts.
// The server listens on 127.0.0.1 only, and ?as= signs anyone in as anyone, so it is honoured only for a request that comes from this
// computer (review 2, m5). --host <address> (for example 0.0.0.0) opens the server to the network, signed in as --as; ?as= from another
// computer is still ignored. The preview serves real-data/ when it exists: do not open it to a network you do not trust.
'use strict';

const http = require('http');
const { makeApp, publicFunctions, runCopies, playNights, fixtures } = require('../local/app');

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; };
const PORT = Number(opt('port', 8787));
const AS = opt('as', 'astella@nssk12.org'); // Andrea Stella, NPS tech (fixtures/f1-staff.csv)
const HOST = opt('host', '127.0.0.1');
const isLoopback = (a) => /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(String(a || ''));

const FIXDIR = opt('fixtures', null);
const SET = FIXDIR ? { real: true, dir: require('path').resolve(FIXDIR), district: JSON.parse(require('fs').readFileSync(require('path').resolve(opt('district')), 'utf8')) }
  : args.includes('--sample') ? { real: false } : fixtures.pick();

// --showcase is how the README screenshots are made, and those are public: it serves only the sample district values (the email domain
// may differ, as the README's recipe has it), never the real ones from real-data/ (review 2, m6).
if (args.includes('--showcase') && SET.real) {
  const sample = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'fixtures', 'district.sample.json'), 'utf8'));
  const served = SET.district || (fixtures.pick().district || {});
  const differs = ['hostDomain', 'adBase', 'adNetbios', 'ssidStaff', 'ssidStudent', 'ouRename', 'extraOUs'].filter((k) => JSON.stringify(served[k] || null) !== JSON.stringify(sample[k] || null));
  if (differs.length) { console.error('--showcase is for screenshots, which are public, so it serves sample district values only; this district file differs from the sample in: ' + differs.join(', ') + '. Use --sample, or the recipe in app/README.md.'); process.exit(1); }
}

// Seed the nightly copies, then a week of nights so Audit has usage history for swaps.
const made = makeApp({ as: AS, fixtures: SET.real ? SET.dir : undefined });
if (SET.real) made.district(SET.district);
if (!SET.real) made.schools(); // the F1 schools with their fake role OUs (T59), as the Schools tab would hold them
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
// --today YYYY-MM-DD: the page runs on that day (the nightly copies above ran on the real clock). For date-driven
// pages, such as Management → Rollover once summer is over, and for the self-test, which always runs on 2026-12-17 (run-selftest.sh): the
// made-up usage ends in mid-December, so on the real clock its Audit findings change from one day to the next.
// The page's own clock follows it (relative times such as "last sync 23 h ago" read the browser's Date): each page load starts at noon
// UTC of that day and runs on from there.
let pageClock = '';
if (opt('today', '')) {
  const day = new Date(opt('today') + 'T12:00:00Z'), startedAt = Date.now();
  app.ctx.now_ = () => new Date(day.getTime() + Date.now() - startedAt); // it starts at noon UTC of that day and ticks: two changes never share a moment
  pageClock = () => '<script>(function () { var D = Date, off = ' + (day.getTime() - Date.now()) + '; function F() { return arguments.length ? new (Function.prototype.bind.apply(D, [null].concat([].slice.call(arguments))))() : new D(D.now() + off); } F.prototype = D.prototype; F.now = function () { return D.now() + off; }; F.UTC = D.UTC; F.parse = D.parse; window.Date = F; })();</script>';
}
// A sample file in the imports folder (next to the master record), so Management → Import has one to pick.
app.gas.state.drive.root.getFoldersByName('Docs').next().getFoldersByName('tech-inventory-imports').next()  // made by setupSheet
  .createFile('new-devices-sample.csv', 'Serial,Model,School,Role\n5CDFOLDER1,Dell 3120,NPS,Spare\n5CDFOLDER2,Dell 3120,NHS,Spare', 'text/csv');
// A Google Sheet and an Excel file there too (T80, rule 77). Their cells come from fixtures/drive-tables.json, keyed by these exact names.
{
  const imports = app.gas.state.drive.root.getFoldersByName('Docs').next().getFoldersByName('tech-inventory-imports').next();
  imports.createFile('F1 new devices (Google Sheet)', '', 'application/vnd.google-apps.spreadsheet');
  imports.createFile('f1-new-devices.xlsx', 'xlsx stand-in (the cells are in fixtures/drive-tables.json)', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}
app.gas.state.echo = true; // after the copies, so their log lines stay quiet
const callable = new Set(publicFunctions(app.ctx).filter((f) => f !== 'doGet'));
const FAKE_COPY = {
  orgUnit: (a) => app.ctx.Store.withLock(() => app.ctx.Store.commit({ appends: [{ tab: 'OU_Copy', record: { path: String(a.path), copied: 'selftest' } }] })),
  removeOrgUnit: (a) => app.ctx.Store.withLock(() => app.ctx.Store.deleteWhere('OU_Copy', (r) => r.path === String(a.path))),
  // An edit made in the Sheet by hand (the only way a device is left without a school, rule 6): the self-test blanks or corrects one cell.
  deviceByHand: (a) => app.byHand(String(a.tab), String(a.serial), a.patch || {})
};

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
  call(admin, 'editDevice', 'FXVM0SD', { warrantyEnd: '2027-06-30' }); // not a room: an assigned device has no room (2026-12-28), and the call would refuse without an error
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
  // A class cart: laptops whose Audit findings differ (one device per kind of finding), plus a few with none, all given the
  // device name "Cart 204-1", "Cart 204-2"... straight in the record (so the Log keeps its few showcase entries). They are assigned
  // devices, which have no room (2026-12-28), so the name is what Search can find them by: a Search for "cart 204" then shows
  // several rows with different Audit marks.
  const audit = call(tech, 'auditList', 'NPS');
  const finding = Object.fromEntries(audit.findings.map((f) => [f.id, f]));
  const laptop = Object.fromEntries(nps.filter((d) => d.role === 'assigned' && d.kind === 'ChromeOS').map((d) => [d.serial, d]));
  const kinds = new Set(), cart = [];
  Object.keys(audit.marks).filter((s) => laptop[s]).forEach((s) => {
    const mine = audit.marks[s].map((id) => finding[id].check).filter((k) => !kinds.has(k)); // a device joins when it shows a kind the cart lacks
    if (mine.length) { mine.forEach((k) => kinds.add(k)); cart.push(s); }
  });
  nps.filter((d) => laptop[d.serial] && !audit.marks[d.serial] && !d.room).slice(0, 3).forEach((d) => cart.push(d.serial));
  app.ctx.Store.commit({ updates: app.ctx.Store.read('Devices').filter((r) => cart.includes(r.serial)).map((r) => ({ tab: 'Devices', row: r._row, record: Object.assign({}, r, { name: 'Cart 204-' + (cart.indexOf(r.serial) + 1) }) })) });
  app.as(admin);
}
// The Waiting queue's timed job (T75) has no trigger in the preview. A poll of the page's Google Admin bar first lets the job run once,
// as a time trigger would between two polls (the bar asks no more often than every 10 seconds). Other jobs are left alone: the
// self-test starts and cancels the users copy and looks at it while it runs.
function tickDrain() {
  const running = app.ctx.Jobs.running();
  if (!running.length || !running.every((j) => j.name === 'gadmin-drain')) return;
  const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  if (trig) app.call('jobTick', { triggerUid: trig.getUniqueId() });
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/') {
    const parameter = Object.fromEntries(url.searchParams);
    // ?as=<email> signs the preview in as that person from then on (preview only: the self-test reads what a second
    // technician's page gets, T51, and then signs back in as the admin).
    if (parameter.as && isLoopback(req.socket.remoteAddress)) app.as(parameter.as); // never for a request from another computer
    if (parameter.selftest && !oldLogSeeded) { oldLogSeeded = true; seedOldLog(); }
    const html = app.ctx.doGet({ parameter }).getContent();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    // ?selftest=1 adds preview/selftest.js, which clicks through the page and
    // writes the results into <pre id="selftest"> (read with --dump-dom).
    const extra = parameter.selftest ? '<script>' + require('fs').readFileSync(require('path').join(__dirname, 'selftest.js'), 'utf8') + '</script>' : '';
    res.end(html.replace('<head>', () => '<head>' + (pageClock ? pageClock() : '') + SHIM + extra)); // a function: the script has $$ in it
    return;
  }
  // Preview only, and not a page function: the self-test puts one made-up fact into a nightly copy, as a night's copy would have
  // written it (a class year's OU at a second school, rule 85), then takes it out again.
  const fake = /^\/fake\/([A-Za-z]+)$/.exec(url.pathname);
  if (req.method === 'POST' && fake && FAKE_COPY[fake[1]]) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      FAKE_COPY[fake[1]](JSON.parse(body || '{}'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  const m = /^\/run\/([A-Za-z0-9]+)$/.exec(url.pathname);
  if (req.method === 'POST' && m) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let out;
      if (m[1] === 'googleAdminProgress') tickDrain(); // the page's Google Admin bar polls: the job's trigger would have fired by now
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

server.listen(PORT, HOST, () => {
  console.log('Preview on http://localhost:' + PORT + '/ as ' + AS + ' (fake services, F1 fixtures, ' + (FIXDIR ? 'fixtures from ' + FIXDIR : SET.real ? 'district values from real-data/' : 'sample district values') + '). Ctrl+C stops it.');
  if (!isLoopback(HOST)) console.log('Listening on ' + HOST + ', so other computers can open it, signed in as ' + AS + ' (?as= still works only from this computer).');
});
