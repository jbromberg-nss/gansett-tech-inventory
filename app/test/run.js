// Runs every app/test/*.test.js with plain node (no dependencies), then the
// suite-wide identity check: no debug log line or error message seen during
// the whole run may contain an email, a fixture name, a student number or a
// staff ID.
//
//   node app/test/run.js            all tests, one worker process per free core (--jobs 8 to insist)
//   node app/test/run.js gate       only files whose name contains "gate"
//   node app/test/run.js --jobs 1   one after another in this process (for a debugger); GTI_JOBS=1 does the same
//
// Each test file runs whole inside one worker, so tests of one file may share state and files may not.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');

const WORKER = '--worker';
// Tests that are red for a reason somebody else is fixing, each with the reason (known-failures.js). They are shown as KNOWN and do not fail the
// run; one that passes anyway fails the run until it is taken off the list.
const KNOWN = require('./known-failures');
const args = process.argv.slice(2);

// --- running files (in a worker, or in this process with one job) -----------------------------------------------------

const tests = [];
let currentFile = '';
global.test = (name, fn) => tests.push({ name, fn, file: currentFile });

async function runFile(f) {
  const out = { file: f, pass: 0, failures: [], known: [] };
  tests.length = 0;
  currentFile = f;
  try {
    require(path.join(__dirname, f));
  } catch (e) {
    out.failures.push('FAIL ' + f + ' > (the file did not load)\n     ' + trace(e));
    return out;
  }
  for (const t of tests.slice()) {
    const known = KNOWN.find((k) => k.file === t.file && k.test === t.name);
    try {
      await t.fn();
      if (known) out.failures.push('FAIL ' + t.file + ' > ' + t.name + '\n     passes now, but app/test/known-failures.js still lists it as a known failure (' + known.reason + '): take it off the list');
      else out.pass += 1;
    } catch (e) {
      if (known) out.known.push('KNOWN ' + t.file + ' > ' + t.name + '\n     ' + known.reason);
      else out.failures.push('FAIL ' + t.file + ' > ' + t.name + '\n     ' + trace(e));
    }
  }
  return out;
}

function trace(e) { return String(e && e.stack || e).split('\n').slice(0, 4).join('\n     '); }

// Identity in anything the code logged or threw, in this process. Matches are masked before they leave it.
function scan() {
  const { captured } = require('../local/gas-fakes');
  const { findIdentity } = require('../local/identity');
  const hits = findIdentity(captured.lines.concat(captured.errors));
  return {
    scanned: captured.lines.length + captured.errors.length,
    hits: hits.length,
    shown: hits.slice(0, 5).map((h) => '     [' + h.kind + ' ' + h.match.replace(/./g, (c, i) => (i ? '*' : c)) + '] ' + h.line.slice(0, 160)),
  };
}

if (args[0] === WORKER) {
  process.on('message', async (m) => {
    if (m.file) return process.send({ result: await runFile(m.file) });
    process.send({ scan: scan() }, () => process.exit(0));
  });
  process.send({ ready: true });
} else {
  main();
}

// --- the run ----------------------------------------------------------------------------------------------------------

async function main() {
  const at = args.indexOf('--jobs');
  const asked = Number(at >= 0 ? args.splice(at, 2)[1] : process.env.GTI_JOBS) || 0;
  const filter = args[0] || '';
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js') && f.includes(filter)).sort();
  // One worker per core that is free now (at least two): several checkouts are often tested at once, and eight workers each would slow all of them.
  const free = Math.max(2, Math.round(os.cpus().length - os.loadavg()[0]));
  const jobs = Math.max(1, Math.min(asked || free, files.length));
  const total = { pass: 0, failed: 0, known: 0, scanned: 0, hits: 0, shown: [] };

  const took = (r) => { total.pass += r.pass; total.failed += r.failures.length; r.failures.forEach((t) => console.log(t)); total.known += (r.known || []).length; (r.known || []).forEach((t) => console.log(t)); };
  const tookScan = (s) => { total.scanned += s.scanned; total.hits += s.hits; total.shown = total.shown.concat(s.shown); };

  if (jobs === 1) {
    for (const f of files) took(await runFile(f));
    tookScan(scan());
  } else {
    // The biggest files first, so that no worker is left alone with a long one at the end.
    const queue = files.slice().sort((a, b) => fs.statSync(path.join(__dirname, b)).size - fs.statSync(path.join(__dirname, a)).size);
    await Promise.all(Array.from({ length: jobs }, () => work(queue, took, tookScan)));
  }

  const failures = [];
  if (total.hits) {
    failures.push('hits');
    console.log('FAIL identity-free logs and errors: ' + total.hits + ' line(s) name a person, e.g.');
    total.shown.slice(0, 5).forEach((l) => console.log(l));
  } else if (!filter && total.scanned < 10) {
    failures.push('scan');
    console.log('FAIL identity-free logs and errors: only ' + total.scanned + ' lines scanned; the suite should exercise logging');
  } else {
    total.pass += 1;
  }
  const failed = total.failed + failures.length;
  console.log((failed ? 'FAILED' : 'OK') + ': ' + total.pass + ' passed, ' + failed + ' failed' + (total.known ? ', ' + total.known + ' known failures (app/test/known-failures.js)' : '') +
    ' (' + files.length + ' files; identity scan over ' + total.scanned + ' log lines and error messages)');
  process.exit(failed ? 1 : 0);
}

// One worker process: takes files until none are left, then reports its identity scan. A worker that dies fails the file it held (its
// identity scan is lost with it, but the run is already red) and a new worker goes on with the files that are left.
function work(queue, took, tookScan) {
  return new Promise((resolve) => {
    const child = fork(__filename, [WORKER], { stdio: 'inherit' });
    let holding = '', done = false;
    child.on('message', (m) => {
      if (m.scan) { done = true; tookScan(m.scan); return; }
      if (m.result) took(m.result);
      holding = queue.shift() || '';
      child.send(holding ? { file: holding } : { end: true });
    });
    child.on('exit', (code, signal) => {
      if (!done) took({ pass: 0, failures: ['FAIL ' + (holding || 'a worker') + ' > (the test process stopped: ' + (signal || 'exit code ' + code) + ')'] });
      resolve(!done && queue.length ? work(queue, took, tookScan) : undefined);
    });
  });
}
