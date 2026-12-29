// How the page's calls grow with the Log (round 2 architecture review M6), before and after the Log's two summaries (app/apps-script/LogIndex.js).
// Scales the F1 fixture app (fake data only) to about 2,300 devices and 6,000 people, fills the Log with N synthetic rows, and for each call prints
// its time in node and the cells it read from the Log (FakeSheet.reads: getRange reads and values.batchGet reads), once with the summaries switched
// off (LogIndex.MIN_ROWS = Infinity: every call reads the Log as it did before) and once with them built (by the job's own chunks). The cell
// counts are the figure to trust: Apps Script reads a Sheet much more slowly than node.
//
//   export PATH=$HOME/.local/node/bin:$PATH
//   node --max-old-space-size=8000 scripts/log-scale-bench.js              the three sizes below, then a table for app/README.md
//   LOG=500000 node --max-old-space-size=8000 scripts/log-scale-bench.js   one size
//
// LOGS (or LOG) is the number of Log rows: 80,000 is about a year, 240,000 three years, 500,000 the six years rule 16 keeps. No real data is used.
// After the summaries are built 1,000 more rows are written (a day or two of work), so the "after" numbers include reading the rows past them.
'use strict';
const path = require('path');
const { makeApp, runCopies, playNights } = require(path.join(__dirname, '..', 'app', 'local', 'app'));
const ADMIN = 'sdomenicali@nssk12.org';
const SIZES = String(process.env.LOG || process.env.LOGS || '80000,240000,500000').split(',').map(Number).filter(Boolean);
const TAIL = 1000;

function build(LOG) {
  const app = makeApp({ as: ADMIN }).schools();
  runCopies(app); playNights(app, 20);
  const techs = new Set(app.rows('Techs').map((t) => t.email));
  const SER = /\bFX[0-9A-Z]{5}\b/g, MAIL = /\b([a-z0-9._-]+)@nssk12\.org\b/gi, NUM = /^(L|R|S)(\d+)$/;
  const rw = (v, k) => (typeof v !== 'string' ? v : v.replace(SER, (m) => m + 'K' + k).replace(MAIL, (m, l) => (techs.has(m.toLowerCase()) ? m : 'k' + k + l + '@nssk12.org')));
  function clone(tab, copies, extra, cap) {
    const rows = app.book.tab(tab), base = rows.slice(1), idx = app.ctx.Schema.tabs[tab];
    for (let k = 1; k < copies; k++) for (const r of base) {
      if (cap && rows.length - 1 >= cap) return;
      const n = r.map((v) => rw(v, k)); if (extra) extra(n, idx, k); rows.push(n);
    }
  }
  const num = (n, idx, k) => { const i = idx.indexOf('Number'); if (i >= 0) { const m = NUM.exec(n[i] || ''); if (m) n[i] = m[1] + (Number(m[2]) + k * 100); else if (n[i]) n[i] = n[i] + k; } };
  clone('Devices', 4, num, 2300); clone('People', 12, null, 6000); clone('GAdmin_Copy', 5, null, 2300);
  clone('PDQ_Copy', 4); clone('Meraki_Copy', 4); clone('Usage', 4);
  return app;
}

// Rows i0 to i1 of a synthetic Log (the same rows whatever the size, so a bigger Log is the smaller one plus more): a mix of Record changes and
// Google Admin writes over the devices and people, with a Tx_Id a few rows to a transaction, as the real code writes them.
function fill(app, i0, i1) {
  const devs = app.rows('Devices'), ppl = app.rows('People'), L = app.book.tab('Log');
  const acts = [['Assign device', 'Record', 'person'], ['Edit device', 'Record', 'room'], ['Write record to Google Admin', 'GAdmin', 'annotatedUser'], ['Unassign device', 'Record', 'person'], ['Edit device', 'Record', 'notes']];
  for (let i = i0; i < i1; i++) {
    const d = devs[(i * 7919) % devs.length], p = ppl[(i * 104729) % ppl.length], a = acts[i % acts.length];
    const when = new Date(Date.UTC(2020, 0, 1) + i * 600000).toISOString();
    L.push(['tx-' + when.replace(/[-:TZ.]/g, '').slice(0, 14) + '-' + (i % 9999).toString(16), when, 'astella@nssk12.org', a[0], d.serial, p.email, a[1], a[2], '', a[2] === 'person' ? p.email : 'x' + i, 'done']);
  }
}

function run(LOG) {
  const t0 = Date.now();
  const app = build(LOG);
  fill(app, 0, LOG);
  console.log('\nLog rows ' + LOG + ' (built in ' + (Date.now() - t0) + ' ms); devices ' + (app.book.tab('Devices').length - 1) + ', people ' + (app.book.tab('People').length - 1));
  app.as(ADMIN);
  const book = app.book, log = book.getSheetByName('Log');
  const logCells = () => log.reads.cells + (log.reads.batchCells || 0);
  const allCells = () => book.sheets.reduce((n, s) => n + s.reads.cells + (s.reads.batchCells || 0), 0);
  const devs = app.rows('Devices'), ppl = app.rows('People');
  const spare = devs.find((d) => d.role === 'spare' && d.school === 'NPS' && !d.person), has = new Set(devs.map((d) => d.person));
  const stud = ppl.find((p) => p.role === 'student' && p.school === 'NPS' && p.suspended !== 'yes' && !has.has(p.email));
  const dev = devs[1500].serial, person = ppl[4000].email;

  // One pass over the calls. `tx` is the Undo target (the assignment the first pass makes).
  function pass(label, tx) {
    const out = [];
    function measure(name, fn, ...args) {
      app.newExecution(); app.as(ADMIN);
      const a = allCells(), l = logCells(), t = process.hrtime.bigint(), r = app.call(fn, ...args), ms = Number(process.hrtime.bigint() - t) / 1e6;
      out.push({ name, ms, all: allCells() - a, log: logCells() - l, error: r.error });
      return r.value;
    }
    measure('doGet', 'doGet', { parameter: {} });
    measure('searchList (all)', 'searchList', '');
    measure('auditList (all)', 'auditList', '');
    measure('devicePage', 'devicePage', dev);
    measure('personPage', 'personPage', person);
    measure('logList (newest 100)', 'logList', 100);
    measure('logList (query: a serial)', 'logList', 100, dev);
    const r = tx ? null : measure('assignDevice (one)', 'assignDevice', spare.serial, stud.email, { schoolMove: 'keep', personalOk: true, suspendedOk: true });
    measure('undoPreview (that change)', 'undoPreview', tx || (r && r.txId));
    out.forEach((o) => console.log(('  ' + label + ' ' + o.name).padEnd(40) + o.ms.toFixed(0).padStart(7) + ' ms   cells ' + String(o.all).padStart(9) + '   of which Log ' + String(o.log).padStart(9) + (o.error ? '   ERROR ' + o.error : '')));
    return { out, tx: tx || (r && r.txId) };
  }

  const LogIndex = app.ctx.LogIndex;
  LogIndex.MIN_ROWS = Infinity;
  const before = pass('before', null);
  LogIndex.MIN_ROWS = 10000; // the bench measures the summaries at every size, so it switches them on below the real number
  // The job's work, chunk by chunk, as the nightly run would do it.
  const b0 = Date.now(), c0 = allCells();
  let chunks = 0;
  for (;;) {
    app.newExecution(); app.as(ADMIN);
    const s = app.ctx.LogIndex.chunk({ cursor: null });
    chunks++;
    if (s.done || chunks > 30) break;
  }
  const built = { ms: Date.now() - b0, cells: allCells() - c0, chunks };
  console.log('  summaries built: ' + chunks + ' chunks, ' + built.ms + ' ms in node, ' + built.cells + ' cells read, Log_Checkpoint ' + app.book.getSheetByName('Log_Checkpoint').rows.length + ' rows, Log_Index ' + app.book.getSheetByName('Log_Index').rows.length + ' rows');
  fill(app, LOG, LOG + TAIL);
  const after = pass('after ', before.tx);
  const same = before.out.filter((o) => after.out.some((a) => a.name === o.name)).map((o) => o.error === after.out.find((a) => a.name === o.name).error);
  if (same.indexOf(false) >= 0) console.log('  NOTE: an error differs between the two passes');
  return { LOG, before: before.out, after: after.out, build: built };
}

const results = SIZES.map(run);

// The table app/README.md keeps (Log cells read per call; `before` is the whole-Log read each call made, `after` the same call with the summaries).
const names = ['auditList (all)', 'devicePage', 'personPage', 'logList (query: a serial)', 'undoPreview (that change)'];
const fmt = (n) => n.toLocaleString('en-US');
console.log('\n| Call, Log cells read | ' + results.map((r) => fmt(r.LOG) + ' rows: before | after').join(' | ') + ' |');
console.log('|---|' + results.map(() => '---|').join(''));
names.forEach((n) => {
  console.log('| `' + n.replace(/ \(.*/, '') + '` | ' + results.map((r) => {
    const b = r.before.find((o) => o.name === n), a = r.after.find((o) => o.name === n);
    return fmt(b.log) + ' | ' + fmt(a.log);
  }).join(' | ') + ' |');
});
console.log('| node time, `auditList` | ' + results.map((r) => { const b = r.before.find((o) => o.name === names[0]), a = r.after.find((o) => o.name === names[0]); return b.ms.toFixed(0) + ' ms | ' + a.ms.toFixed(0) + ' ms'; }).join(' | ') + ' |');
console.log('| building both summaries, cells read | ' + results.map((r) => fmt(r.build.cells) + ' | (' + r.build.chunks + ' chunks)').join(' | ') + ' |');
