// Round 2 architecture review M6: every path that reads the Log read all of it, and the Log keeps six years (about 500,000 rows). Audit's
// look-back, the device page, the person page and Undo now read a summary of the rows up to some row N and only the rows after it
// (app/apps-script/LogIndex.js). These tests hold the answers to what reading the whole Log gives: the same app, the same Sheet, the same
// calls, once with the summaries switched off (LogIndex.MIN_ROWS = Infinity: every path is the whole-Log read it was) and once with them
// on, over the fixtures plus a long made-up Log, through a trim, an Undo, a hand-deleted row, a Sheet from before the summaries, and
// fresh executions.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const T0 = Date.parse('2024-03-01T12:00:00.000Z');
const OFF = Infinity;
// newExecution() runs the app's files again, so the knobs a test sets on LogIndex are set again after each one (a real execution starts from the code).
const LOW = 1000; // the tests run the summaries on Logs of a few thousand rows, so MIN_ROWS is lowered; one test checks the real number and runs both sides of a threshold
const cfg = { MIN_ROWS: undefined, CHUNK_ROWS: undefined, SHARD_MAX: undefined, LOG_GAP: undefined };
function exe(app) {
  app.newExecution();
  Object.keys(cfg).forEach((k) => { if (cfg[k] !== undefined) (k === 'LOG_GAP' ? app.ctx.Store : app.ctx.LogIndex)[k] = cfg[k]; });
  return app;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The fixture app with its nightly copies run, and a clock that stands still (so two answers can be compared).
function fresh(min) {
  cfg.MIN_ROWS = min === undefined ? LOW : min;
  cfg.CHUNK_ROWS = cfg.SHARD_MAX = cfg.LOG_GAP = undefined;
  const app = makeApp({ as: ADMIN }).schools();
  app.ctx.LogIndex.MIN_ROWS = cfg.MIN_ROWS;
  runCopies(app);
  const clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  return app;
}

// A made-up Log of n rows, written over the fixture devices and people (and some serials and people the record does not know), in the Log's
// order of writing: mostly in time order, with ties in When, a few late rows under old transactions (a drained queue), blank serials and
// people, names with a tab in them, and every kind of row Audit's look-back reads.
function longLog(app, n, seed, startRow) {
  const rand = rng(seed || 7);
  const devs = app.rows('Devices').slice(0, 160).map((d) => d.serial).concat(['ZZ0001', 'ZZ0002', 'ZZ0003', 'TAB\tSERIAL', 'Z.Z']);
  const people = app.rows('People').slice(0, 120).map((p) => p.email).concat(['gone1@nssk12.org', 'gone2@nssk12.org', 'tab\tperson@nssk12.org']);
  const names = app.rows('People').slice(0, 120).map((p) => p.firstName + ' ' + p.lastName + ' (6) ' + p.secondId + ' ' + p.email);
  const hot = devs[3], hotPerson = people[5];
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const out = [], txs = [];
  let when = T0 + (startRow || 0) * 61000, tx = null, lastWhen = '';
  for (let i = 0; i < n; i++) {
    if (!tx || rand() < 0.4) {
      if (rand() > 0.1) when += 61000 + Math.floor(rand() * 90000);
      lastWhen = new Date(when).toISOString();
      tx = { id: 'tx-' + lastWhen.replace(/[-:TZ.]/g, '').slice(0, 14) + '-' + Math.floor(rand() * 65536).toString(16).padStart(4, '0'), when: lastWhen };
      if (rand() < 0.01) tx.id = 'tx-odd|id~' + i; // a Tx_Id with the characters the block text uses
      txs.push(tx);
    }
    // a row of an earlier transaction written later (a drained queue): one of the last few hundred, or, rarely, any
    const late = rand() < 0.02 && txs.length > 50;
    const t = late ? txs[Math.max(0, txs.length - 1 - Math.floor(rand() * (rand() < 0.1 ? txs.length : 300)))] : tx;
    const serial = rand() < 0.04 ? '' : rand() < 0.1 ? hot : pick(devs);
    const person = rand() < 0.3 ? '' : rand() < 0.08 ? hotPerson : pick(people);
    const r = { txId: t.id, when: t.when, tech: TECH, action: 'Edit device', serial, person, system: 'Record', field: 'room', old: '', 'new': 'R' + i, result: 'done' };
    const k = rand();
    if (k < 0.16) Object.assign(r, { action: 'Assign device', field: 'person', 'new': person });
    else if (k < 0.2) Object.assign(r, { action: 'Unassign device', field: 'person', 'new': '' });
    else if (k < 0.23) Object.assign(r, { action: pick(['Add device', 'Import', 'Import assignments']), field: pick(['inventory', 'serial']), 'new': 'in' });
    else if (k < 0.26) Object.assign(r, { action: 'Change role', field: 'role', 'new': pick(['spare', 'assigned']) });
    else if (k < 0.28) Object.assign(r, { action: pick(['Undelete', 'Undo Delete device', 'Delete device']), field: 'inventory', 'new': pick(['in', 'in', 'out']) });
    else if (k < 0.62) {
      const f = pick(['annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes', 'orgUnitPath', 'deprovision', 'notes', 'annotatedUser']);
      const res = pick(['done', 'done', 'done', 'done', 'done', 'done', 'done', 'refused', 'unknown']);
      Object.assign(r, { action: pick(['Assign device', 'Write record to Google Admin', 'Edit device']), system: 'GAdmin', field: f, result: res,
        old: 'o' + i, 'new': f === 'annotatedUser' ? pick(names) : f === 'notes' ? 'Sticky key\n\n--- history ---\n' + t.when.slice(0, 10) + ' ' + pick(names) : f === 'orgUnitPath' ? '/NPS/Students/20' + (30 + Math.floor(rand() * 9)) : f === 'annotatedAssetId' ? 'L' + Math.floor(rand() * 30) : 'v' + i });
    } else if (k < 0.64) Object.assign(r, { system: 'Note', field: 'note', 'new': 'left on it' });
    else if (k < 0.66) Object.assign(r, { system: 'Seen', field: 'seen', 'new': '2024-03-04' });
    out.push(r);
  }
  return out;
}

function appendLog(app, rows) { app.ctx.Store.commit({ appends: rows.map((record) => ({ tab: 'Log', record })) }); }

// Reads the Log tab as the objects the app sees.
function logRows(app) { return app.rows('Log'); }

// Everything this round reads the Log for, answered for some devices, people and transactions; one fresh execution each, as in Apps Script.
function answers(app, probe) {
  exe(app); // each call below is an execution of its own as far as reads go (Store.memoize); the code is started again once
  const call = (fn, ...a) => { app.as(ADMIN); return plain(app.call(fn, ...a)); };
  return {
    audit: call('auditList', ''),
    devices: probe.serials.map((s) => call('devicePage', s)),
    people: probe.people.map((e) => call('personPage', e)),
    undo: probe.txs.map((t) => call('undoPreview', t, ''))
  };
}

function withMin(app, min, fn) {
  const was = cfg.MIN_ROWS;
  cfg.MIN_ROWS = min;
  app.ctx.LogIndex.MIN_ROWS = min;
  try { return fn(); } finally { cfg.MIN_ROWS = was; app.ctx.LogIndex.MIN_ROWS = was; }
}

// Runs the building job to its end, as the timed triggers would.
function runJob(app) {
  for (let i = 0; i < 60 && app.ctx.Jobs.running().length; i++) {
    const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
    if (!trig) break;
    app.call('jobTick', { triggerUid: trig.getUniqueId() });
  }
}

const covers = (app, tab) => { const sh = app.gas.book.getSheetByName(tab); return sh && sh.rows.length >= 5 ? Number(sh.rows[1][1]) : null; };

// The look-back as the code before the summaries folded it, row by row over the whole Log (copied from Audit.list as it was), reduced to what the
// checks read of each entry: the oracle for the new fold.
function oracle(rows, COPY_FIELD, part) {
  const notesTexts = {};
  const lastDone = {}, addedOn = {}, personChanged = {}, userWrite = {}, undeletedOn = {}, lastW = {}, becameSpare = {};
  rows.forEach((r) => {
    if (r.system === 'GAdmin' && COPY_FIELD[r.field] && r.serial) {
      const kw = r.serial + ' ' + r.field;
      if (!lastW[kw] || r.when >= lastW[kw].when) lastW[kw] = r;
    }
    if (r.system === 'Record' && r.field === 'person' && r.serial && (!personChanged[r.serial] || r.when > personChanged[r.serial])) personChanged[r.serial] = r.when;
    if (r.system === 'GAdmin' && r.field === 'annotatedUser' && r.serial && (!userWrite[r.serial] || r.when >= userWrite[r.serial].when)) userWrite[r.serial] = r;
    if (r.system === 'Record' && (r.action === 'Import' || r.action === 'Add device' || (r.action === 'Import assignments' && r.field === 'inventory')) && (!addedOn[r.serial] || r.when > addedOn[r.serial].when)) addedOn[r.serial] = r;
    if (r.system === 'Record' && r.serial && ((r.field === 'role' && r['new'] === 'spare') || (r.field === 'inventory' && r['new'] === 'in' && /^Undelete$|^Undo .*Delete$/.test(r.action))) &&
        (!becameSpare[r.serial] || r.when > becameSpare[r.serial])) becameSpare[r.serial] = r.when;
    if (r.system === 'Record' && r.field === 'inventory' && r['new'] === 'in' && /^Undelete$|^Undo .*Delete$/.test(r.action)) undeletedOn[r.serial] = r;
    if (r.system !== 'GAdmin' || r.result !== 'done' || !COPY_FIELD[r.field] || r.field === 'deprovision') return;
    const m = lastDone[r.serial] = lastDone[r.serial] || {};
    if (!m[r.field] || r.when >= m[r.field].when) m[r.field] = r;
    if (r.field === 'notes') { // the texts the tool has written, each once, the latest last, the last six
      const seen = notesTexts[r.serial] = notesTexts[r.serial] || [], t = part(r['new']);
      const at = seen.indexOf(t);
      if (at >= 0) seen.splice(at, 1);
      seen.push(t);
      if (seen.length > 6) seen.shift();
    }
  });
  const bad = (r) => r.result === 'refused' || r.result === 'unknown';
  const map = (o, f) => { const out = {}; Object.keys(o).forEach((k) => { out[k] = f(o[k]); }); return out; };
  return {
    lastW: map(lastW, (r) => ({ serial: r.serial, field: r.field, when: r.when, result: r.result, 'new': bad(r) ? r['new'] : '' })),
    personChanged,
    userWrite: map(userWrite, (r) => ({ when: r.when, result: r.result })),
    addedOn: map(addedOn, (r) => ({ when: r.when, action: r.action })),
    becameSpare,
    undeletedOn: map(undeletedOn, () => true),
    lastDone: map(lastDone, (m) => map(m, (r) => ({ when: r.when, 'new': r['new'] }))),
    notesTexts
  };
}

// What a scan of one Log column finds, the answer logRowsOf must give.
function scan(rows, key, values, from) {
  return rows.map((r, i) => ({ r, row: i + 2 })).filter((x) => x.row >= (from || 2) && values.indexOf(x.r[key]) >= 0).map((x) => x.row);
}

function probeOf(app, rows) {
  const have = new Set(app.rows('Devices').map((d) => d.serial)), known = new Set(app.rows('People').map((p) => p.email));
  const withDevice = rows.filter((r) => r.serial && have.has(r.serial));
  const serials = [have.has('FXVM0SD') ? 'FXVM0SD' : withDevice[0].serial, withDevice[100].serial, withDevice[500].serial, withDevice[withDevice.length - 1].serial];
  const people = [rows.find((r) => r.person && known.has(r.person)).person, (rows.slice(40).find((r) => r.person && known.has(r.person)) || {}).person].filter(Boolean);
  return { serials: Array.from(new Set(serials)), people: Array.from(new Set(people)), txs: [] };
}

// --- the pure parts ----------------------------------------------------------------------------------------------

test('the index texts round trip: row lists, shards (a name too common to keep becomes a scan), blocks of Tx_Ids and the fingerprint probes', () => {
  const { LogIndex } = makeApp({ seed: false }).ctx;
  const rows = [2, 3, 9, 1000, 1001, 123456];
  assert.deepStrictEqual(plain(LogIndex.rowsDecode_(LogIndex.rowsEncode_(rows))), rows);
  assert.deepStrictEqual(plain(LogIndex.rowsDecode_('')), []);
  // shard: rows past what the index covers (left by an interrupted write) are dropped and added again, never doubled
  const map = {};
  LogIndex.shardMerge_(map, { 's:A': [3, 5], 'p:x@y': [4] }, 1, 'g1');
  const text = LogIndex.shardMerge_(LogIndex.shardParse_(LogIndex.shardFormat_('g1', map)), { 's:A': [7, 9] }, 5, 'g1');
  assert.deepStrictEqual(plain(LogIndex.rowsDecode_(LogIndex.shardFind_(text, 's:A'))), [3, 5, 7, 9]);
  const again = LogIndex.shardMerge_(LogIndex.shardParse_(text), { 's:A': [6, 7, 9] }, 5, 'g1'); // 7 and 9 were there past `covers` 5
  assert.deepStrictEqual(plain(LogIndex.rowsDecode_(LogIndex.shardFind_(again, 's:A'))), [3, 5, 6, 7, 9]);
  assert.strictEqual(LogIndex.shardFind_(again, 's:B'), '');
  assert.strictEqual(LogIndex.shardGen_(again), 'g1');
  LogIndex.SHARD_MAX = 60;
  const crowded = LogIndex.shardMerge_({}, { 's:small': [2], 's:big': Array.from({ length: 80 }, (_, i) => 10 + i * 3), 'p:mid': [5, 6, 7] }, 1, 'g2');
  assert.strictEqual(LogIndex.shardFind_(crowded, 's:big'), '*', 'the biggest name is left to the scan');
  assert.strictEqual(LogIndex.shardFind_(crowded, 's:small'), '2'.replace('2', (2).toString(36)));
  assert.ok(crowded.length <= 80);
  // Tx_Id blocks: only the ids Store.tx makes; each block keeps its lowest and highest
  const id = (n, h) => 'tx-202403011200' + String(n).padStart(2, '0') + '-' + h;
  const z = { B: 3, blocks: [] };
  LogIndex.zoneFold_(z.blocks, 3, 2, [id(5, 'bbbb'), id(1, 'aaaa'), '', id(9, 'dddd'), '', '', 'tx-odd|id', id(7, 'cccc')]); // rows 2..9: blocks 2-4, 5-7, 8-10
  assert.deepStrictEqual(plain(z.blocks), [[id(1, 'aaaa'), id(5, 'bbbb')], [id(9, 'dddd'), id(9, 'dddd')], [id(7, 'cccc'), id(7, 'cccc')]]);
  const text2 = LogIndex.zoneFormat_(3, z.blocks, 4);
  assert.strictEqual(text2, '3|' + id(1, 'aaaa') + '~' + id(5, 'bbbb') + '|' + id(9, 'dddd') + '~' + id(9, 'dddd') + '|' + id(7, 'cccc') + '~' + id(7, 'cccc') + '|~');
  assert.deepStrictEqual(plain(LogIndex.zoneParse_(text2)), { B: 3, blocks: [[id(1, 'aaaa'), id(5, 'bbbb')], [id(9, 'dddd'), id(9, 'dddd')], [id(7, 'cccc'), id(7, 'cccc')], [null, null]] });
  assert.deepStrictEqual(plain(LogIndex.zoneParse_('7')), { B: 7, blocks: [] });
  assert.deepStrictEqual(plain(LogIndex.zoneCoarsen_(LogIndex.zoneParse_('3|a~b|c~d|~'))), { B: 6, blocks: [['a', 'd'], [null, null]] });
  assert.strictEqual(LogIndex.zoneParse_('x'), null);
  // fingerprint rows: row 2, row N, the one before it and six between, nothing for no Log
  assert.deepStrictEqual(plain(LogIndex.probeRows_(1)), []);
  assert.deepStrictEqual(plain(LogIndex.probeRows_(3)), [2, 3]);
  const probes = plain(LogIndex.probeRows_(1000));
  assert.ok(probes[0] === 2 && probes[probes.length - 1] === 1000 && probes.includes(999) && probes.length === 9, probes.join(','));
  assert.strictEqual(LogIndex.hash53_('a'), LogIndex.hash53_('a'));
  assert.notStrictEqual(LogIndex.hash53_('a'), LogIndex.hash53_('b'));
  assert.strictEqual(LogIndex.json_({ s: 'é\u2603' }), '{"s":"\\u00e9\\u2603"}', 'plain ASCII, so no cell splits a character');
  assert.ok(!LogIndex.keyOk_('') && !LogIndex.keyOk_('a\tb') && !LogIndex.keyOk_('a\nb') && LogIndex.keyOk_('FX1'));
});

// --- the look-back and the index over a long Log -------------------------------------------------------------------

test('the folded look-back is what folding every row gives: one pass, a checkpoint plus the rows after it, and chunk by chunk', () => {
  const app = fresh();
  const COPY = plain(app.ctx.Actions.COPY_FIELD);
  appendLog(app, longLog(app, 4000));
  const want = oracle(logRows(app), COPY, app.ctx.Plan.deviceNotesPart);
  assert.ok(Object.keys(want.lastW).length > 100 && Object.keys(want.lastDone).length > 50 && Object.keys(want.undeletedOn).length > 10, 'the made-up Log has something in every look-back');
  // 1. the whole Log, no summary
  const full = withMin(app, OFF, () => plain(exe(app).ctx.Audit.lookBack_()));
  assert.deepStrictEqual(full, want);
  assert.deepStrictEqual(Object.keys(full.lastW), Object.keys(want.lastW), 'in the order the Log first names them: Audit lists its findings in that order');
  // 2. built a chunk at a time by the job's own steps, then read back
  cfg.CHUNK_ROWS = 1500;
  const log = app.gas.book.getSheetByName('Log');
  let chunks = 0;
  for (;;) { const r = exe(app).ctx.LogIndex.advanceAudit_(1500); chunks++; if (r.done) break; assert.ok(chunks < 10); }
  assert.strictEqual(chunks, 3);
  assert.strictEqual(covers(app, 'Log_Checkpoint'), log.rows.length);
  assert.deepStrictEqual(plain(exe(app).ctx.Audit.lookBack_()), want, 'read back from the checkpoint');
  // 3. 700 more rows folded in after the checkpoint
  appendLog(app, longLog(app, 700, 99, 4000));
  const want2 = oracle(logRows(app), COPY, app.ctx.Plan.deviceNotesPart);
  const before = log.reads.cells;
  const got2 = plain(exe(app).ctx.Audit.lookBack_());
  assert.deepStrictEqual(got2, want2, 'the checkpoint and the rows after it');
  assert.deepStrictEqual(Object.keys(got2.lastW), Object.keys(want2.lastW));
  assert.ok(log.reads.cells - before < 700 * 7 + 100, 'only the new rows were read: ' + (log.reads.cells - before));
  // 4. a chunk catches the checkpoint up and it still equals the whole fold
  while (!exe(app).ctx.LogIndex.advanceAudit_(1500).done);
  assert.strictEqual(covers(app, 'Log_Checkpoint'), log.rows.length);
  assert.deepStrictEqual(plain(exe(app).ctx.Audit.lookBack_()), want2);
});

test('a Log row is found by serial, person or transaction the same through the index as by scanning the column, whatever the Log looks like', () => {
  const app = fresh();
  appendLog(app, longLog(app, 4000));
  let all = logRows(app);
  cfg.SHARD_MAX = 1500; // so that the busiest serial and person are too common for a shard and are left to the scan
  while (!exe(app).ctx.LogIndex.advanceIndex_(1500).done);
  assert.strictEqual(covers(app, 'Log_Index'), all.length + 1);
  appendLog(app, longLog(app, 300, 5, 4000)); // rows past what the index covers
  all = logRows(app);
  const serials = Array.from(new Set(all.map((r) => r.serial))), people = Array.from(new Set(all.map((r) => r.person))), txs = Array.from(new Set(all.map((r) => r.txId)));
  const rand = rng(3), pick = (a, n) => Array.from({ length: n }, () => a[Math.floor(rand() * a.length)]);
  const tests = [];
  pick(serials, 60).concat(['nobody', 'TAB\tSERIAL', '', 'constructor']).forEach((s) => tests.push(['serial', [s]]));
  pick(people, 40).concat(['nobody@nssk12.org', 'tab\tperson@nssk12.org', '']).forEach((s) => tests.push(['person', [s]]));
  pick(txs, 80).concat(['tx-nope', 'tx-odd|id~12']).forEach((s) => tests.push(['txId', [s]]));
  tests.push(['serial', pick(serials, 8)], ['serial', pick(serials, 40)], ['person', pick(people, 6)], ['txId', pick(txs, 5)], ['serial', []]);
  tests.push(['serial', [all[40].serial], 2500], ['txId', [all[3000].txId], 2800], ['person', [all[4200].person || 'x'], 4000], ['serial', [all[100].serial], 99999]);
  assert.ok(tests.length > 190);
  const sh = app.gas.book.getSheetByName('Log');
  let viaIndex = 0;
  for (const [key, values, from] of tests) {
    exe(app);
    const m = app.ctx.LogIndex.meta_('index');
    assert.ok(m && m.covers === covers(app, 'Log_Index'), 'the index fits the Log');
    const res = plain(app.ctx.Store.logRowsOf(key, values, from));
    assert.deepStrictEqual(res, scan(all, key, values, from), key + ' ' + JSON.stringify(values).slice(0, 60) + ' from ' + from);
    viaIndex++;
  }
  assert.strictEqual(viaIndex, tests.length);
  // the index was really used: a serial's rows cost a few hundred cells of the Log, not a column of it
  const dev = all.find((r) => r.serial && !/\t/.test(r.serial) && r.serial !== all[3].serial);
  exe(app);
  const cells0 = sh.reads.cells + (sh.reads.batchCells || 0);
  app.ctx.Store.logRowsOf('serial', [dev.serial]);
  const used = sh.reads.cells + (sh.reads.batchCells || 0) - cells0;
  assert.ok(used < 300 * 1 + 11 * 20 + 400, 'cells of the Log read for one serial: ' + used + ' (the whole column is ' + all.length + ')');
});

test('a name too common to keep in the index and a name with a tab in it are looked up by scan, and still found', () => {
  const app = fresh();
  appendLog(app, longLog(app, 1500));
  const all = logRows(app);
  cfg.SHARD_MAX = 300;
  while (!exe(app).ctx.LogIndex.advanceIndex_(100000).done);
  const text = app.gas.book.getSheetByName('Log_Index').rows.slice(5).map((r) => r[1]).join('\n');
  assert.ok(/\t\*(\n|$)/.test(text), 'some name was turned into "scan"');
  assert.ok(!/TAB\tSERIAL/.test(text.replace(/\n/g, '')), 'a name with a tab is never written into a shard');
  exe(app);
  Array.from(new Set(all.map((r) => r.serial))).forEach((sr) => assert.deepStrictEqual(plain(app.ctx.Store.logRowsOf('serial', [sr])), scan(all, 'serial', [sr]), 'serial ' + JSON.stringify(sr)));
});

// --- the same answers on the pages, through everything that changes the Log -------------------------------------------

test('Audit, the device page, the person page and Undo answer the same with the summaries as without, after more rows, a trim, an Undo, a hand-deleted row and a restore', () => {
  const app = fresh();
  appendLog(app, longLog(app, 3000));
  const first = logRows(app);
  const probe = probeOf(app, first);
  // a real change of two devices, so Undo has a transaction to undo, with Record rows and rows after it
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS' && !d.person);
  const stud = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && p.suspended !== 'yes' && !app.rows('Devices').some((d) => d.person === p.email));
  app.as(ADMIN);
  const a = app.call('assignDevice', spare.serial, stud.email, { schoolMove: 'keep', personalOk: true, suspendedOk: true }).value;
  assert.ok(a && a.ok, JSON.stringify(a));
  app.call('setDeviceNotes', spare.serial, 'second change');
  probe.serials.push(spare.serial);
  probe.people.push(stud.email);
  probe.txs.push(a.txId, first[300].txId, 'tx-nope');
  const sameAsFull = (label) => {
    const want = withMin(app, OFF, () => answers(app, probe));
    const got = answers(app, probe);
    assert.deepStrictEqual(got.audit, want.audit, label + ': Audit');
    assert.deepStrictEqual(got.devices, want.devices, label + ': device pages');
    assert.deepStrictEqual(got.people, want.people, label + ': person pages');
    assert.deepStrictEqual(got.undo, want.undo, label + ': undo previews');
    return want;
  };
  const checks = sameAsFull('no summary yet, an older Sheet');
  assert.ok(checks.audit.value.findings.length > 20, 'Audit has something to say');
  assert.ok(checks.audit.value.findings.some((f) => /^(earlierChange|outside|behind|recordOnly|deprovisioned|annotated)/.test(f.check)), 'and some of it comes from the Log: ' + Array.from(new Set(checks.audit.value.findings.map((f) => f.check))).join(','));
  assert.ok(checks.devices.every((d) => d.value && d.value.log.length > 0), 'every device page shows its Log');
  assert.ok(checks.undo[0].value && checks.undo[0].value.devices.length === 1, 'Undo of the assignment previews: ' + JSON.stringify(checks.undo[0]).slice(0, 200));
  assert.ok(checks.undo[2].error && /No such transaction/.test(checks.undo[2].error));
  // the first Audit call on a Sheet that has no checkpoint reads the Log whole and saves one; a job builds the index
  assert.strictEqual(covers(app, 'Log_Checkpoint'), app.gas.book.getSheetByName('Log').rows.length);
  runJob(app);
  assert.strictEqual(covers(app, 'Log_Index'), app.gas.book.getSheetByName('Log').rows.length);
  sameAsFull('summaries built');
  // more rows after them: real changes, and a long stretch of made-up ones
  app.call('setDeviceNotes', spare.serial, 'third change');
  appendLog(app, longLog(app, 900, 31, 3100));
  probe.txs.push(logRows(app)[3500].txId);
  sameAsFull('rows past the summaries');
  // an Undo, which writes its own rows, and the pages after it
  const u = app.call('undoTransaction', a.txId, '', {}).value;
  assert.ok(u && u.ok, JSON.stringify(u));
  sameAsFull('after an Undo');
  // a Log row deleted by hand after the summaries' last row changes nothing; one before it makes them unfit, and the pages read the Log itself
  const log = app.gas.book.getSheetByName('Log');
  const atEnd = log.rows.length;
  appendLog(app, longLog(app, 50, 8, 4100));
  log.rows.splice(atEnd + 10, 1);
  sameAsFull('a row deleted after the summaries');
  assert.ok(exe(app).ctx.LogIndex.meta_('index'), 'the index still fits a Log whose later rows changed');
  log.rows.splice(1500, 1);
  assert.strictEqual(exe(app).ctx.LogIndex.meta_('index'), null, 'the fingerprint no longer fits');
  assert.strictEqual(exe(app).ctx.LogIndex.meta_('audit'), null);
  sameAsFull('a row deleted inside the summaries');
  assert.strictEqual(covers(app, 'Log_Checkpoint'), log.rows.length, 'the Audit call read the Log and saved a checkpoint that fits');
  runJob(app);
  assert.strictEqual(covers(app, 'Log_Index'), log.rows.length, 'built again');
  assert.ok(exe(app).ctx.LogIndex.meta_('index') && exe(app).ctx.LogIndex.meta_('audit'));
  sameAsFull('built again after the deleted row');
  // a restore: the Log put back to an earlier copy of itself (fewer rows) with the summaries as they were
  const copy = log.rows.map((r) => r.slice());
  log.rows.length = 2500;
  sameAsFull('the Log restored to a shorter copy');
  log.rows = copy;
  runJob(app);
  sameAsFull('and put back');
  // across the end of an execution: nothing is kept but the Sheet
  const one = plain(exe(app).call('devicePage', probe.serials[1]));
  assert.deepStrictEqual(one, withMin(app, OFF, () => plain(exe(app).call('devicePage', probe.serials[1]))));
});

test('Remove old Log rows empties both summaries in the same write; Audit and the pages then read the Log and the job builds them again', () => {
  const app = fresh();
  // 1,500 old rows (2012) and 1,700 new ones
  appendLog(app, longLog(app, 1500, 21).map((r) => Object.assign(r, { when: '2012' + r.when.slice(4), txId: 'tx-2012' + r.txId.slice(7) })));
  appendLog(app, longLog(app, 1700, 22, 1500));
  exe(app).call('auditList', '');
  exe(app);
  app.ctx.LogIndex.kick();
  runJob(app);
  const log = app.gas.book.getSheetByName('Log');
  assert.strictEqual(covers(app, 'Log_Index'), log.rows.length);
  assert.strictEqual(covers(app, 'Log_Checkpoint'), log.rows.length);
  const probe = probeOf(app, logRows(app).slice(2000));
  probe.txs.push(logRows(app)[2500].txId);
  const hadText = app.gas.book.getSheetByName('Log_Checkpoint').rows.map((r) => r.join(' ')).join('\n');
  assert.ok(/Sticky key/.test(hadText), 'the checkpoint holds Log values (it is a copy of what the Log holds)');
  const old = logRows(app).filter((r) => r.when.slice(0, 4) === '2012');
  assert.strictEqual(old.length, 1500);
  const rowsBefore = log.rows.length;
  app.as(ADMIN);
  const r = exe(app).call('runLogTrim', 6).value;
  assert.ok(r && r.ok && r.removed === 1500, JSON.stringify(r));
  for (const tab of ['Log_Checkpoint', 'Log_Index']) {
    const rows = app.gas.book.getSheetByName(tab).rows;
    assert.strictEqual(rows.length, 5, tab + ' has only its header rows left');
    assert.strictEqual(Number(rows[1][1]), 1, tab + ' covers nothing');
    assert.strictEqual(rows[2][1], '');
  }
  assert.ok(!/Sticky key|@nssk12/.test(app.gas.book.getSheetByName('Log_Checkpoint').rows.map((x) => x.join(' ')).join('\n')), 'nothing of the removed rows is left');
  assert.strictEqual(log.rows.length, rowsBefore - 1500 + 2, 'the removed rows are gone, and the copy and the trim have a line each');
  // the pages answer from the Log while there are no summaries, and the same after the job
  const sameAsFull = (label) => {
    const want = withMin(app, OFF, () => answers(app, probe)), got = answers(app, probe);
    assert.deepStrictEqual(got, want, label);
  };
  sameAsFull('right after the trim');
  assert.ok(covers(app, 'Log_Checkpoint') > 1, 'the Audit call saved a checkpoint of what is left');
  runJob(app);
  assert.strictEqual(covers(app, 'Log_Index'), log.rows.length);
  sameAsFull('built again');
  // a trim between a summary's reading and its writing: the write is refused
  const before = exe(app).ctx.LogIndex.mark_();
  app.ctx.Settings.set('LOG_TRIM_MARK', String(before + 1));
  assert.strictEqual(app.ctx.LogIndex.saveAudit_(app.ctx.Audit.foldNew_(), log.rows.length, before, true), false);
});

// --- a Sheet from before the summaries, small Logs, the lock, the job ------------------------------------------------------

test('a Sheet with neither tab works, and the first Audit call builds the checkpoint; a short Log never writes either, and does not even make the tabs', () => {
  const app = fresh(10000);
  // short Log: nothing written, nothing read differently
  const some = app.rows('Devices')[0].serial;
  app.call('setDeviceNotes', some, 'x');
  app.call('auditList', '');
  app.call('devicePage', some);
  assert.strictEqual(covers(app, 'Log_Checkpoint'), null, 'no checkpoint for a short Log');
  assert.strictEqual(app.gas.book.getSheetByName('Log_Checkpoint'), null, 'the tab is not even made');
  assert.strictEqual(app.gas.book.getSheetByName('Log_Index'), null);
  assert.strictEqual(app.ctx.Jobs.running().length, 0, 'and no job');
  // a Log just past the real threshold, in a Sheet from before the tabs
  appendLog(app, longLog(app, 10100));
  const book = app.gas.book;
  book.sheets = book.sheets.filter((s) => s.name !== 'Log_Checkpoint' && s.name !== 'Log_Index');
  assert.strictEqual(book.getSheetByName('Log_Checkpoint'), null);
  const probe = { serials: [app.rows('Devices')[5].serial, logRows(app)[2000].serial].filter(String), people: [], txs: [logRows(app)[2000].txId] };
  const want = withMin(app, OFF, () => answers(app, probe));
  const got = answers(app, probe);
  assert.deepStrictEqual(got, want);
  const cp = book.getSheetByName('Log_Checkpoint');
  assert.ok(cp, 'the call made the tab');
  assert.strictEqual(Number(cp.rows[1][1]), book.getSheetByName('Log').rows.length);
  assert.strictEqual(cp.rows[0].join('|'), 'Part|Value');
  assert.strictEqual(cp.protections.length, 1, 'locked like every tab');
  assert.strictEqual(cp.protections[0].isWarningOnly(), false);
  assert.ok(app.ctx.Jobs.running().some((j) => j.name === 'log-index'), 'and asked the job to build the index');
  runJob(app);
  assert.ok(book.getSheetByName('Log_Index'));
  assert.strictEqual(covers(app, 'Log_Index'), book.getSheetByName('Log').rows.length);
  assert.deepStrictEqual(answers(app, probe), want, 'and the same with the index too');
  // setupSheet leaves them to the job
  book.sheets = book.sheets.filter((s) => s.name !== 'Log_Checkpoint' && s.name !== 'Log_Index');
  app.as(app.gas.state.owner);
  app.call('setupSheet');
  assert.strictEqual(book.getSheetByName('Log_Checkpoint'), null);
  assert.strictEqual(book.getSheetByName('Log_Index'), null);
});

test('the Log summaries switch on at one number, 150,000 rows, and Status says how far off that is', () => {
  const app = makeApp({ as: ADMIN });
  const L = app.ctx.LogIndex;
  assert.strictEqual(L.MIN_ROWS, 150000);
  const src = require('fs').readdirSync(require('path').join(__dirname, '..', 'apps-script')).filter((f) => /\.(js|html)$/.test(f) && f !== 'LogIndex.js')
    .filter((f) => /150[_,]?000/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', f), 'utf8')));
  assert.deepStrictEqual(src, [], 'no second copy of the number: ' + src.join(', '));
  const s = app.call('status').value.log;
  assert.strictEqual(s.summariesFrom, 150000);
  assert.ok(s.rows < s.summariesFrom);
  L.MIN_ROWS = Infinity;
  assert.strictEqual(app.call('status').value.log.summariesFrom, 0, 'switched off: the page says the Log is always read whole');
});

test('both sides of the threshold: one row short of it nothing is read, built or made, and the answers are the whole-Log answers; at it the summaries are used and the answers are the same', () => {
  const app = fresh(5000);
  const have = app.ctx.Store.logCount();
  appendLog(app, longLog(app, 4999 - have));
  assert.strictEqual(app.ctx.Store.logCount(), 4999);
  const probe = { serials: [app.rows('Devices')[5].serial, logRows(app)[2000].serial].filter(String), people: [app.rows('People')[3].email], txs: [logRows(app)[2000].txId] };
  const want = withMin(app, OFF, () => answers(app, probe));
  const below = answers(app, probe);
  assert.deepStrictEqual(below, want, 'one row short: the same answers');
  assert.strictEqual(app.gas.book.getSheetByName('Log_Checkpoint'), null, 'nothing was made');
  assert.strictEqual(app.gas.book.getSheetByName('Log_Index'), null);
  assert.strictEqual(app.ctx.Jobs.running().length, 0, 'no job asked for');
  assert.strictEqual(exe(app).ctx.LogIndex.kick(), false);
  appendLog(app, longLog(app, 1, 9, 5000));
  assert.strictEqual(app.ctx.Store.logCount(), 5000);
  const wantAt = withMin(app, OFF, () => answers(app, probe));
  const at = answers(app, probe);
  assert.deepStrictEqual(at, wantAt, 'at the threshold: the same answers');
  assert.ok(app.gas.book.getSheetByName('Log_Checkpoint'), 'now the checkpoint is made');
  assert.ok(app.ctx.Jobs.running().some((j) => j.name === 'log-index'), 'and the job is asked for');
  runJob(app);
  assert.deepStrictEqual(answers(app, probe), wantAt, 'with both summaries built: the same');
  assert.strictEqual(covers(app, 'Log_Index'), app.gas.book.getSheetByName('Log').rows.length);
});

test('a summary written by other code is never read: it is rebuilt (the version is worked out from the fold itself)', () => {
  const app = fresh();
  appendLog(app, longLog(app, 3000));
  const probe = { serials: [app.rows('Devices')[5].serial], people: [], txs: [] };
  const want = withMin(app, OFF, () => answers(app, probe));
  assert.deepStrictEqual(answers(app, probe), want);
  runJob(app);
  const log = app.gas.book.getSheetByName('Log').rows.length;
  assert.strictEqual(covers(app, 'Log_Checkpoint'), log);
  assert.strictEqual(covers(app, 'Log_Index'), log);
  const shapeOf = (tab) => String(app.gas.book.getSheetByName(tab).rows[3][1]);
  assert.strictEqual(shapeOf('Log_Checkpoint').split(';').length, 3, 'the header names the version of the fold that built it');
  const was = shapeOf('Log_Checkpoint');
  // a deploy that changes what the look-back keeps: the old checkpoint's rows would give the old rule's answer for ever
  exe(app);
  const inner = app.ctx.Audit.foldRow_;
  app.ctx.Audit.foldRow_ = function (st, r) { if (r.field === 'room') r['new'] = 'changed'; return inner.call(this, st, r); };
  assert.notStrictEqual(app.ctx.LogIndex.versionOf_('audit'), was.split(';')[2]);
  assert.strictEqual(app.ctx.LogIndex.auditBase(), null, 'a checkpoint of another version is not read');
  assert.ok(!app.ctx.LogIndex.readMeta_('Log_Checkpoint'));
  // a deploy that adds a map to the state: the old state has no such map and the Audit must not throw on it
  app.ctx.Audit.foldNew_ = (function (f) { return function () { const st = f(); st.newMap = {}; return st; }; })(app.ctx.Audit.foldNew_);
  app.ctx.Audit.foldRow_ = inner;
  assert.ok(!app.call('auditList', '').error);
  runJob(app);
  assert.strictEqual(covers(app, 'Log_Checkpoint'), log, 'rebuilt by the job');
  assert.notStrictEqual(shapeOf('Log_Checkpoint'), was);
  assert.ok(app.ctx.LogIndex.auditBase(), 'and used again');
  // the index the same way: other code to lay it out, other version
  const was2 = shapeOf('Log_Index');
  app.ctx.LogIndex.shardFormat_ = function (g, m) { return 'x' + g; };
  assert.ok(!app.ctx.LogIndex.readMeta_('Log_Index'), 'an index laid out by other code is not read');
  assert.strictEqual(was2.split(';').length, 3);
});

test('a checkpoint is saved without the lock being waited for, and not from inside a lock; a trim that ran meanwhile refuses the write', () => {
  const app = fresh();
  const Store = app.ctx.Store;
  appendLog(app, longLog(app, 1500));
  // the lock is busy: the call still answers, and saves nothing
  const realLock = app.ctx.LockService.getScriptLock;
  app.ctx.LockService.getScriptLock = () => ({ tryLock: () => false, releaseLock() {}, hasLock: () => false });
  const want = withMin(app, OFF, () => plain(exe(app).call('auditList', '')));
  const got = plain(exe(app).call('auditList', ''));
  app.ctx.LockService.getScriptLock = realLock;
  assert.deepStrictEqual(got, want);
  assert.strictEqual(covers(app, 'Log_Checkpoint'), null);
  // the lock held by the caller: nothing is saved from inside it either
  exe(app).ctx.Store.withLock(() => { app.ctx.Audit.lookBack_(); });
  assert.strictEqual(covers(app, 'Log_Checkpoint'), null);
  // a stale state (read before a trim) is never written
  const mark = exe(app).ctx.LogIndex.mark_();
  app.ctx.Settings.set('LOG_TRIM_MARK', String(mark + 1));
  assert.strictEqual(app.ctx.LogIndex.saveAudit_(app.ctx.Audit.foldNew_(), 100, mark), false);
  assert.strictEqual(covers(app, 'Log_Checkpoint'), null);
  // and the lock is held while it is written
  const seen = [];
  exe(app);
  const orig = app.ctx.Store.commit;
  app.ctx.Store.commit = function (c) { seen.push(app.gas.state.lockHeld); return orig.call(app.ctx.Store, c); };
  app.ctx.Audit.lookBack_();
  app.ctx.Store.commit = orig;
  assert.ok(seen.length > 0 && seen.every((x) => x === true), 'every write of the checkpoint was inside the lock: ' + seen.join(','));
  assert.strictEqual(app.gas.state.lockHeld, false);
  assert.ok(covers(app, 'Log_Checkpoint') > 1);
});

test('the nightly run and a Log with no summary start the job once; nothing starts for a short Log or when both are as far as the Log', () => {
  const app = fresh(1000);
  assert.strictEqual(app.ctx.LogIndex.kick(), false, 'a short Log');
  appendLog(app, longLog(app, 1100));
  assert.strictEqual(exe(app).ctx.LogIndex.kick(), true);
  assert.strictEqual(exe(app).ctx.LogIndex.kick(), false, 'already running');
  runJob(app);
  const log = app.gas.book.getSheetByName('Log');
  const s = app.ctx.Jobs.load('log-index');
  assert.strictEqual(s.done, true);
  assert.deepStrictEqual(plain(s.cursor), { audit: log.rows.length, index: log.rows.length });
  assert.strictEqual(exe(app).ctx.LogIndex.kick(), false, 'both are as far as the Log');
  appendLog(app, longLog(app, 5, 4, 1100));
  assert.strictEqual(exe(app).ctx.LogIndex.kick(), true, 'five rows behind');
  runJob(app);
  assert.deepStrictEqual(plain(app.ctx.Jobs.load('log-index').cursor), { audit: log.rows.length, index: log.rows.length });
  // the nightly entry point starts it
  appendLog(app, longLog(app, 5, 4, 1200));
  assert.ok(/LogIndex\.kick\(\)/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Code.js'), 'utf8').split('function nightly')[1].split('\n')[1]));
});

// --- the cost, and what is in the two tabs -------------------------------------------------------------------------------

test('with the summaries a call reads a few hundred cells of the Log, not a column of it', () => {
  const app = fresh();
  appendLog(app, longLog(app, 6000));
  const all = logRows(app);
  const sh = app.gas.book.getSheetByName('Log');
  const cells = (fn) => { const a = sh.reads.cells + (sh.reads.batchCells || 0); fn(); return sh.reads.cells + (sh.reads.batchCells || 0) - a; };
  const count = {};
  all.forEach((r) => { count[r.serial] = (count[r.serial] || 0) + 1; });
  const serial = Object.keys(count).find((k) => k && count[k] > 5 && count[k] < 25 && app.rows('Devices').some((d) => d.serial === k));
  const person = all.find((r) => r.person && all.filter((x) => x.person === r.person).length < 60 && app.rows('People').some((p) => p.email === r.person)).person;
  const tx = app.call('setDeviceNotes', app.rows('Devices')[2].serial, 'a note').value.txId;
  cfg.LOG_GAP = 5; // a Log of 6,000 rows is dense; at 500,000 rows a device's rows are thousands apart and are never read as one block
  const calls = () => { exe(app); app.as(ADMIN); app.call('auditList', ''); app.call('devicePage', serial); app.call('personPage', person); app.call('undoPreview', tx, ''); };
  const whole = withMin(app, OFF, () => cells(calls));
  exe(app).call('auditList', '');
  runJob(app);
  const summarised = cells(calls);
  assert.ok(whole > 6000 * 7, 'whole-Log reads: ' + whole);
  assert.ok(summarised < whole / 10, 'with the summaries: ' + summarised + ' cells, without: ' + whole);
});

test('the two tabs hold nothing the Log does not hold, and no export has gained a column or a table', () => {
  const app = fresh();
  appendLog(app, longLog(app, 2000));
  exe(app).call('auditList', '');
  runJob(app);
  const book = app.gas.book;
  const logText = new Set();
  logRows(app).forEach((r) => Object.keys(r).forEach((k) => { if (k !== '_row') logText.add(r[k]); }));
  // every name in the index is a serial or a person in the Log; every text in the checkpoint's state is a value the Log holds
  const serials = new Set(logRows(app).map((r) => r.serial)), people = new Set(logRows(app).map((r) => r.person));
  const index = book.getSheetByName('Log_Index').rows.slice(5).map((r) => r[1]).join('\n').split('\n').filter((l) => l.indexOf('\t') > 0).map((l) => l.slice(0, l.indexOf('\t')));
  assert.ok(index.length > 100);
  const txIds = new Set(logRows(app).map((r) => r.txId));
  index.forEach((k) => assert.ok((k[0] === 's' ? serials : k[0] === 'p' ? people : txIds).has(k.slice(2)), 'in the Log: ' + k));
  const state = JSON.parse(book.getSheetByName('Log_Checkpoint').rows.slice(5).map((r) => r[1].replace(/^[^|]*\|/, '')).join(''));
  const strings = [];
  (function walk(o, key) { if (typeof o === 'string') strings.push([key, o]); else if (o && typeof o === 'object') Object.keys(o).forEach((k) => walk(o[k], k)); })(state, '');
  assert.ok(strings.length > 500);
  strings.filter(([key, v]) => key === 'new' && v).forEach(([, v]) => assert.ok(logText.has(v), 'a value of the Log: ' + v.slice(0, 40)));
  // Management → Exports and the AI-safe Log file: the tabs are not exportable, and the Log's file has the columns it had
  assert.ok(!('Log_Checkpoint' in app.ctx.Plan.AI_COLUMNS) && !('Log_Index' in app.ctx.Plan.AI_COLUMNS));
  assert.match(app.call('exportTable', 'Log_Index', 'full').error || '', /No such table/);
  assert.match(app.call('exportTable', 'Log_Checkpoint', 'ai').error || '', /No such table/);
  const head = (kind) => { const f = app.call('exportLog', kind).value; return f && f.header ? f.header : Object.keys(f || {}); };
  const withTabs = [head('ai'), head('full')];
  book.sheets = book.sheets.filter((s) => s.name !== 'Log_Checkpoint' && s.name !== 'Log_Index');
  assert.deepStrictEqual([head('ai'), head('full')], withTabs, 'the files are the same without the tabs');
});
