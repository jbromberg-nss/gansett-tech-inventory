// The Google Admin bar asks the server how far the writes have got. It asks every 10 seconds while they drain, rarely while nothing can
// drain (writes off, or all waiting for approval: days), never while the tab is hidden, and backs off when the server does not answer.
// The bar's code is cut out of Index.html and run with a fake clock, a fake document and a server the test answers by hand.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');

function makeBar(admin) {
  const a = html.indexOf('  var GBAR_MS = 10000');
  const b = html.indexOf('  /** A message, for 6 s');
  assert.ok(a > 0 && b > a, 'the Google Admin bar block moved');
  const timers = [];
  const calls = [];
  const els = { gbar: { hidden: true, innerHTML: '' }, gbtext: { textContent: '' } };
  const listeners = {};
  const ctx = {
    esc: (v) => String(v),
    $: (id) => els[id] || null,
    BOOT: { tech: { admin: !!admin } },
    document: { visibilityState: 'visible', addEventListener(ev, fn) { listeners[ev] = fn; } },
    run(fn) { return new Promise((resolve, reject) => calls.push({ fn, resolve, reject })); },
    setTimeout(fn, ms) { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimeout(t) { if (t) t.live = false; },
    Math,
  };
  vm.createContext(ctx);
  vm.runInContext(html.slice(a, b) + '; this.gbarDraw = gbarDraw; this.gbarNote = gbarNote;', ctx);
  // the bar's own text lands in gbtext once drawn: a tiny stand-in for innerHTML parsing
  const draw = ctx.gbarDraw;
  ctx.gbarDraw = (p) => { draw(p); els.gbtext.textContent = (/<span id="gbtext">([^<]*)<\/span>/.exec(els.gbar.innerHTML) || [])[1] || ''; };
  vm.runInContext('gbarDraw = this.gbarDraw', ctx);
  const next = () => timers.filter((t) => t.live).pop();
  return { ctx, calls, timers, els, listeners, next, fire() { const t = next(); t.live = false; t.fn(); return t; } };
}
const settle = () => new Promise((r) => setImmediate(r));
const draining = { waiting: 12, written: 3, total: 15, failed: 0 };

test('writes that are draining are asked about every 10 seconds', () => {
  const bar = makeBar(true);
  bar.ctx.gbarDraw(draining);
  assert.strictEqual(bar.next().ms, 10000);
  assert.match(bar.els.gbtext.textContent, /^Updating Google Admin: 3 of 15 devices done\.$/);
});

test('writes that cannot drain (turned off, or all waiting for an admin\'s approval) are asked about every 2 minutes, not every 10 seconds', () => {
  const off = makeBar(true);
  off.ctx.gbarDraw({ waiting: 4, written: 0, total: 4, why: 'off' });
  assert.strictEqual(off.next().ms, 120000);
  const approval = makeBar(true);
  approval.ctx.gbarDraw({ waiting: 4, written: 0, total: 4, approval: 4 });
  assert.strictEqual(approval.next().ms, 120000);
  const some = makeBar(true);
  some.ctx.gbarDraw({ waiting: 4, written: 0, total: 4, approval: 1 });
  assert.strictEqual(some.next().ms, 10000, 'some of them can still drain');
});

test('a hidden tab does not ask; it asks once when the tab is shown again', async () => {
  const bar = makeBar(true);
  bar.ctx.gbarDraw(draining);
  bar.ctx.document.visibilityState = 'hidden';
  bar.fire();
  assert.strictEqual(bar.calls.length, 0, 'asked while hidden');
  assert.strictEqual(bar.timers.filter((t) => t.live).length, 0, 'and set no timer to ask again');
  bar.ctx.document.visibilityState = 'visible';
  bar.listeners.visibilitychange();
  assert.strictEqual(bar.calls.length, 1, 'one question when the tab is back');
  bar.calls[0].resolve(draining);
  await settle();
  assert.strictEqual(bar.next().ms, 10000, 'and the 10 second rhythm resumes');
  bar.listeners.visibilitychange();
  assert.strictEqual(bar.calls.length, 1, 'a tab that was never hidden does not ask again');
});

test('when the server does not answer, each failed question waits twice as long as the last up to 5 minutes, and after three the bar says it is not updating', async () => {
  const bar = makeBar(true);
  bar.ctx.gbarDraw(draining);
  const waits = [];
  for (let i = 0; i < 7; i++) {
    bar.fire();
    bar.calls[i].reject(new Error('NetworkError: Connection failure due to HTTP 0'));
    await settle();
    waits.push(bar.next().ms);
  }
  assert.deepStrictEqual(waits, [20000, 40000, 80000, 160000, 300000, 300000, 300000]);
  assert.match(bar.els.gbtext.textContent, /Not updating: the server did not answer\.$/);
  // and one answer puts everything back
  bar.fire();
  bar.calls[7].resolve(draining);
  await settle();
  assert.strictEqual(bar.next().ms, 10000);
  assert.doesNotMatch(bar.els.gbtext.textContent, /Not updating/);
});

test('the bar names what is happening in words a technician uses', () => {
  const bar = makeBar(true);
  bar.ctx.gbarDraw({ waiting: 1, written: 0, total: 1, why: 'off', failed: 0 });
  assert.match(bar.els.gbtext.textContent, /^Google Admin writes are off: 1 device waiting\.$/);
  bar.ctx.gbarDraw({ waiting: 2, written: 0, total: 2, approval: 2 });
  assert.match(bar.els.gbtext.textContent, /^Google Admin: 2 devices wait for an admin\u2019s approval\.$/);
  bar.ctx.gbarDraw({ waiting: 5, written: 3, total: 8, failed: 1, approval: 1 });
  assert.match(bar.els.gbtext.textContent, /^Updating Google Admin: 3 of 8 devices done, 1 waiting for approval, 1 failed\.$/);
  bar.ctx.gbarDraw({ waiting: 0 });
  assert.strictEqual(bar.els.gbar.hidden, true);
});
