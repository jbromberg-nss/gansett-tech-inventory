// A server call the page stops waiting for (the page's own timeout; google.script.run has none and cannot cancel a call): what it says,
// which jobs get longer, and that the answer of an older call never replaces a newer one. The page is one inline script, so these tests
// cut the pure parts out of Index.html and run them with a fake google.script.run and a fake clock; the browser self-test
// (preview/selftest.js) clicks through the rest.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');

// The block of the page script from "google.script.run has no timeout" to the Google Admin bar: the timeouts, run() and newest().
function block() {
  const a = html.indexOf('  // google.script.run has no timeout');
  const b = html.indexOf('  // The Google Admin bar (rule 90)');
  assert.ok(a > 0 && b > a, 'the run() block moved');
  return html.slice(a, b);
}

// A page with a fake clock and a server whose answers the test gives by hand.
function makePage() {
  const timers = [];
  let now = 0;
  const sent = [];
  const ctx = {
    google: { script: { run: null } }, BOOT: { askable: [] },
    gbarNote() {}, clearNotice() {},
    setTimeout(fn, ms) { const t = { fn, at: now + ms, ms, live: true }; timers.push(t); return t; },
    clearTimeout(t) { if (t) t.live = false; },
  };
  ctx.google.script.run = (function make(ok, fail) {
    return new Proxy({}, { get(_, name) {
      if (name === 'withSuccessHandler') return (f) => make(f, fail);
      if (name === 'withFailureHandler') return (f) => make(ok, f);
      return (...args) => { sent.push({ name, args, ok, fail }); };
    } });
  })(null, null);
  vm.createContext(ctx);
  vm.runInContext(block() + '; this.run = run; this.newest = newest; this.SLOW_WORDS = SLOW_WORDS;', ctx);
  return {
    run: ctx.run, newest: ctx.newest, words: ctx.SLOW_WORDS, sent,
    advance(ms) { now += ms; timers.filter((t) => t.live && t.at <= now).forEach((t) => { t.live = false; t.fn(); }); },
    timers,
  };
}
const settle = () => new Promise((r) => setImmediate(r));
const outcome = (p) => { const o = {}; p.then((v) => { o.value = v; o.done = true; }, (e) => { o.error = e; o.done = true; }); return o; };

test('a call nobody answers in 60 seconds ends as a warning that the server may still be working, never as "Try again"', async () => {
  const pg = makePage();
  const o = outcome(pg.run('searchList', ''));
  pg.advance(59000); await settle();
  assert.ok(!o.done, 'still waiting at 59 s');
  pg.advance(2000); await settle();
  assert.ok(o.done && o.error, 'gave up at 61 s');
  assert.strictEqual(o.error.timeout, true, 'marked, so a multi-part run and the toast can tell it from a refusal');
  assert.match(o.error.message, /may still finish/);
  assert.match(o.error.message, /check the Log/i);
  assert.doesNotMatch(o.error.message, /No answer from the server\. Try again/, 'the old text invited the same click again, which repeated a copy or a write');
  assert.match(o.error.message, /before you try again/, 'it says what to do first');
});

test('the long jobs (archive now, the Google Admin catch-up, warranty checks, a copy, the rollover write, the bulk runs) wait the 6 minutes Apps Script allows', async () => {
  for (const job of ['archiveNow', 'catchUpGAdmin', 'checkAllWarranties', 'runCopy', 'runLogTrim', 'removeForGood', 'runSummerWrite', 'runImport', 'testConnections', 'undoTransaction', 'approveWaiting', 'runBulk', 'batchFix', 'resyncDevices']) {
    const pg = makePage();
    const o = outcome(pg.run(job));
    pg.advance(61000); await settle();
    assert.ok(!o.done, job + ' was given up on at 61 s while the server may still be working');
    pg.advance(330000); await settle();
    assert.ok(o.done && o.error && o.error.timeout, job + ' never gave up');
  }
  // a change to 20 or 25 devices is written in rounds inside the call and can take a minute or more, so the bulk runs wait too; an ordinary call keeps the short limit
  const pg = makePage();
  const o = outcome(pg.run('searchList', 'x'));
  pg.advance(61000); await settle();
  assert.ok(o.done && o.error.timeout, 'searchList');
});

test('an answer that arrives before the limit resolves the call and stops the clock; a failure passes the server\'s own error through', async () => {
  const pg = makePage();
  const a = outcome(pg.run('searchList', ''));
  pg.sent[0].ok({ devices: [] });
  await settle();
  assert.deepStrictEqual(a.value, { devices: [] });
  pg.advance(500000); await settle();
  assert.strictEqual(a.error, undefined, 'a timer fired after the answer');
  const b = outcome(pg.run('searchList', ''));
  pg.sent[1].fail(new Error('Something went wrong (ref 3f9a2).'));
  await settle();
  assert.match(b.error.message, /ref 3f9a2/);
  assert.ok(!b.error.timeout);
});

test('only the newest call of a kind may draw its answer: a slow older reply that arrives last is dropped', () => {
  const pg = makePage();
  const first = pg.newest('audit');
  const second = pg.newest('audit');
  assert.strictEqual(first(), false, 'the older call is stale as soon as a newer one starts');
  assert.strictEqual(second(), true);
  const other = pg.newest('list');
  assert.strictEqual(second(), true, 'a call of another kind does not make it stale');
  assert.strictEqual(other(), true);
});

test('the device list, the Audit and the calendar each keep only their newest answer, and a stale one neither draws nor complains', () => {
  const fn = (name) => { const m = new RegExp('\\n  function ' + name + '\\([\\s\\S]*?\\n  }\\n').exec(html); assert.ok(m, name); return m[0]; };
  assert.match(fn('loadList'), /newest\('list'\)[\s\S]*if \(!mine\(\) \|\|/);
  assert.match(fn('loadList'), /function \(e\) \{ if \(mine\(\)\) fail\('loading the device list'\)\(e\); \}/);
  assert.match(fn('loadAudit'), /newest\('audit'\)[\s\S]*if \(!mine\(\) \|\|/);
  assert.match(fn('loadAudit'), /if \(!quiet && mine\(\)\) fail\('loading Audit'\)/);
  assert.match(fn('loadCalendar'), /newest\('calendar'\)[\s\S]*if \(!mine\(\)\) return;/);
  // the nine calls that open Management each keep their own newest answer too
  assert.match(fn('loadMgmt'), /newest\('mg:' \+ key\)/);
});
