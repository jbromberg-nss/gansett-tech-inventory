// A change waits 10 seconds (7 for an Audit fix) under "Click to undo" before it is written. The change is an object in the page's state (S.pending),
// drawn in one strip that no redraw replaces; the button that was clicked wears the countdown only as a courtesy, and only on the page it was started on.
// These tests run the page's own act() and its helpers with fake buttons and a fake clock; the browser self-test (preview/selftest.js) runs the same
// things in a real page. Covered here: a double click asks once, Click to undo writes nothing, a question answered No or refused frees the button, a second
// change saves the first at once and says so, a change whose answer never came is named (and never called "not saved" until the server says so), the
// countdown never lands on another device's page, and closing or reloading the page while a change is pending asks first.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
function cut(name) {
  const m = new RegExp('\\n  function ' + name + '\\([\\s\\S]*?\\n  }\\n').exec(html);
  assert.ok(m, 'Index.html has no function ' + name);
  return m[0];
}

function makeButton(attrs, label) {
  const cls = new Set();
  const b = {
    attrs: Object.assign({}, attrs), innerHTML: label, style: {}, offsetWidth: 120, disabled: false, isConnected: true, tagName: 'BUTTON',
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, hasAttribute(k) { return k in this.attrs; },
    setAttribute(k, v) { this.attrs[k] = String(v); }, removeAttribute(k) { delete this.attrs[k]; },
  };
  return b;
}

function makePage(buttons, where) {
  const timers = [], said = [], strip = { hidden: true, innerHTML: '' };
  const view = { kind: 'device', key: where || 'FXNKZQY', data: { record: { serial: where || 'FXNKZQY' } } };
  const ctx = {
    S: { pending: null, queued: [], writing: [], lost: [], tab: 'search', view, bulk: { running: false }, leaving: false },
    BOOT: { tech: { email: 'tech@example.org' } },
    said, OFFLINE: /NetworkError|HTTP 0|Failed to fetch|Load failed/i,
    esc: (v) => String(v), toast: (t) => said.push('toast: ' + t), notice: (k, t) => said.push('notice: ' + t),
    handle: (r) => said.push('handle: ' + JSON.stringify(r)), refresh: () => said.push('refresh'), render: () => said.push('render'),
    problem: (e, doing, what) => said.push('problem: ' + what + ' | ' + e.message),
    seen: (serials) => { const o = {}; serials.forEach((s) => { o[s] = 'stamp-' + s; }); return o; },
    controlSel: () => '', mgDirty: () => false, nameOf: (e) => e, when: (w) => w, problemText: (e) => e.message, plural: (n, w) => n + ' ' + w,
    run: () => Promise.resolve({}), $: (id) => (id === 'pend' ? strip : null),
    document: {
      querySelectorAll: (sel) => {
        if (sel === '[data-pend],[data-pend-wait]') return buttons.filter((b) => b.hasAttribute('data-pend') || b.hasAttribute('data-pend-wait'));
        return buttons.filter((b) => b.attrs['data-a'] && sel === '[data-a="' + b.attrs['data-a'] + '"]');
      },
    },
    setTimeout(fn, ms) { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimeout(t) { if (t) t.live = false; },
    setInterval() { return 1; }, clearInterval() {},
    Date, Promise, Array, Object, String, Math, JSON, Number,
  };
  const listeners = {};
  ctx.window = { addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); } };
  vm.createContext(ctx);
  const code = 'var pendIds = 0, pendTurn = Promise.resolve(), pendTick = null;' + ['whereKey', 'whereOf', 'hereNow', 'serialsOf', 'flushPending', 'btnSelector', 'findOne', 'act', 'begin', 'free', 'commit', 'afterWrite',
    'leave', 'undoPending', 'outcomeUnknown', 'lose', 'tickPending', 'drawPending', 'paintPending', 'wear', 'unwear', 'unsavedWork'].map(cut).join('');
  vm.runInContext(code + '; Object.assign(this, { act, flushPending, undoPending, paintPending, drawPending, unsavedWork, hereNow });', ctx);
  // The page's own beforeunload handler (the one after the comment that begins "Whatever the page would drop").
  const a = html.indexOf('  // Whatever the page would drop'), b = html.indexOf('\n\n  prefsApply();', a);
  assert.ok(a > 0 && b > a, 'Index.html no longer has the beforeunload handler');
  vm.runInContext(html.slice(a, b), ctx);
  // What the browser does when the tab closes or reloads: it fires beforeunload and shows its question when the handler asked for one.
  const closeTab = () => {
    const e = { defaultPrevented: false, returnValue: undefined, preventDefault() { this.defaultPrevented = true; } };
    (listeners.beforeunload || []).forEach((fn) => fn(e));
    return { asks: e.defaultPrevented && !!e.returnValue, event: e };
  };
  const live = () => timers.filter((t) => t.live);
  return { ctx, timers, said, strip, closeTab, view, fire() { const t = live().pop(); t.live = false; t.fn(); } };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const deferred = () => { const d = {}; d.promise = new Promise((res) => { d.resolve = res; }); return d; };
const assignBtn = () => makeButton({ 'data-a': 'assign' }, 'Assign…');

test('a double click on a change that asks first asks once: the button is off while the questions are open, and the countdown starts only with the last answer', async () => {
  const btn = assignBtn(), pg = makePage([btn]);
  const q = deferred();
  let asked = 0, wrote = 0;
  const ask = () => { asked++; return q.promise; };
  pg.ctx.act(btn, 'Assigned to Nelson', () => { wrote++; return Promise.resolve({ ok: true }); }, 'assign', 0, ask, 'FXNKZQY');
  await settle();
  assert.strictEqual(btn.disabled, true, 'off while the questions are open');
  assert.strictEqual(pg.ctx.S.pending.state, 'asking');
  assert.match(pg.strip.innerHTML, /Checking before it starts: FXNKZQY: Assigned to Nelson/, 'the strip says a change is being checked');
  await pg.ctx.act(btn, 'Assigned to Nelson', () => { wrote++; return Promise.resolve({ ok: true }); }, 'assign', 0, ask, 'FXNKZQY');
  assert.strictEqual(asked, 1, 'asked twice');
  q.resolve({});
  await settle();
  assert.strictEqual(pg.ctx.S.pending.state, 'counting');
  assert.strictEqual(btn.disabled, false, 'back on once the countdown runs, so the click can undo it');
  assert.match(btn.innerHTML, /Assigned to Nelson\. Click to undo\./);
  assert.match(pg.strip.innerHTML, /FXNKZQY: Assigned to Nelson\. Saves in/);
  assert.match(pg.strip.innerHTML, /Click to undo/);
  assert.strictEqual(wrote, 0, 'nothing written during the wait');
});

test('Click to undo puts back the button\'s own label, writes nothing, empties the strip, and the button works again', async () => {
  const btn = assignBtn(), pg = makePage([btn]);
  let wrote = 0;
  const go = () => pg.ctx.act(btn, 'Assigned to Nelson', () => { wrote++; return Promise.resolve({ ok: true }); }, 'assign', 0, () => Promise.resolve({}), 'FXNKZQY');
  await go(); await settle();
  assert.match(btn.innerHTML, /Click to undo/);
  pg.ctx.undoPending(btn.getAttribute('data-pend')); // what a click on the countdown does
  assert.strictEqual(btn.innerHTML, 'Assign…', 'the label after Cancel');
  assert.ok(!btn.classList.contains('pending'));
  assert.strictEqual(pg.ctx.S.pending, null);
  assert.ok(pg.said.some((s) => /Cancelled FXNKZQY: Assigned to Nelson: nothing was written/.test(s)));
  assert.strictEqual(pg.strip.hidden, true, 'the strip is empty again');
  assert.strictEqual(wrote, 0);
  await go(); await settle(); // and it can be started again
  assert.match(btn.innerHTML, /Click to undo/);
  pg.fire(); await settle();
  assert.strictEqual(wrote, 1, 'the second time it ran out and wrote once');
});

test('a question answered No frees the button and writes nothing; a question that fails passes the error on and frees it too', async () => {
  const btn = assignBtn(), pg = makePage([btn]);
  let wrote = 0;
  await pg.ctx.act(btn, 'Assigned', () => { wrote++; return Promise.resolve({}); }, 'assign', 0, () => Promise.resolve(null), 'FXNKZQY');
  assert.strictEqual(btn.disabled, false);
  assert.strictEqual(btn.innerHTML, 'Assign…');
  assert.strictEqual(pg.ctx.S.pending, null);
  assert.strictEqual(wrote, 0);
  await assert.rejects(pg.ctx.act(btn, 'Assigned', () => Promise.resolve({}), 'assign', 0, () => Promise.reject(new Error('boom')), 'FXNKZQY'), /boom/);
  assert.strictEqual(btn.disabled, false);
  assert.strictEqual(pg.ctx.S.pending, null);
});

test('a write the server refused after the wait names the change that was not saved, in words', async () => {
  const btn = assignBtn(), pg = makePage([btn]);
  await pg.ctx.act(btn, 'Assigned to Nelson', () => Promise.reject(new Error('Busy: another change is being saved. Try again.')), 'assign', 0, null, 'FXNKZQY');
  pg.fire(); await settle();
  assert.ok(pg.said.some((s) => s === 'problem: FXNKZQY: Assigned to Nelson | Busy: another change is being saved. Try again.'), pg.said.join(' / '));
  assert.strictEqual(pg.ctx.S.lost.length, 0, 'the server answered, so the page knows it was not saved');
});

test('a change whose answer never came stays in the strip, named, as "not confirmed": the page does not say it was not saved', async () => {
  const btn = assignBtn(), pg = makePage([btn]);
  await pg.ctx.act(btn, 'Assigned to Nelson', () => Promise.reject(Object.assign(new Error('NetworkError: Connection failure due to HTTP 0'), { name: 'NetworkError' })), 'assign', 0, null, 'FXNKZQY');
  pg.fire(); await settle();
  assert.strictEqual(pg.ctx.S.lost.length, 1);
  assert.match(pg.strip.innerHTML, /Not confirmed:<\/b> FXNKZQY: Assigned to Nelson\. The connection dropped before the server answered, so it may or may not have been saved\./);
  assert.match(pg.strip.innerHTML, /data-lost-check/, 'a check that asks the server whether it was saved');
  assert.doesNotMatch(pg.strip.innerHTML, /was not saved/);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(pg.ctx.S.lost[0].stamps)), { FXNKZQY: 'stamp-FXNKZQY' }, 'the check compares with the stamp the page held when the change started');
  assert.ok(pg.said.some((s) => /Not confirmed: FXNKZQY: Assigned to Nelson/.test(s)), 'a message names it too');
  const t = makeButton({ 'data-a': 'assign' }, 'Assign…'), pg2 = makePage([t]);
  await pg2.ctx.act(t, 'Assigned', () => Promise.reject(Object.assign(new Error('No answer'), { timeout: true })), 'assign', 0, null, 'FXNKZQY');
  pg2.fire(); await settle();
  assert.strictEqual(pg2.ctx.S.lost.length, 1, 'the page\'s own timeout is as unknown as a dropped connection');
});

test('starting a second change while one counts saves the first at once and says so; the two are never mixed up', async () => {
  const b1 = assignBtn(), b2 = makeButton({ 'data-a': 'unassign' }, 'Unassign'), pg = makePage([b1, b2]);
  const wrote = [];
  await pg.ctx.act(b1, 'Assigned to Nelson', () => { wrote.push('first'); return Promise.resolve({ ok: true }); }, 'assign', 0, null, 'FXNKZQY');
  assert.strictEqual(pg.ctx.S.pending.what, 'FXNKZQY: Assigned to Nelson');
  const second = pg.ctx.act(b2, 'Unassigned', () => { wrote.push('second'); return Promise.resolve({ ok: true }); }, 'unassign', 0, null, 'FXNKZQY');
  await second; await settle();
  assert.deepStrictEqual(wrote, ['first'], 'the first is written at once, the second is counting');
  assert.ok(pg.said.some((s) => /Saved now: FXNKZQY: Assigned to Nelson\. You started another change/.test(s)), pg.said.join(' / '));
  assert.strictEqual(pg.ctx.S.pending.what, 'FXNKZQY: Unassigned');
  assert.strictEqual(pg.ctx.S.pending.state, 'counting');
});

test('the countdown is drawn on its own device\'s page only: scanning another device while the questions are on their way does not put it on that page', async () => {
  const btn = assignBtn(), pg = makePage([btn], 'FXNKZQY');
  const q = deferred();
  pg.ctx.act(btn, 'Assigned to Max', () => Promise.resolve({ ok: true }), 'assign', 0, () => q.promise, 'FXNKZQY');
  await settle();
  // the technician scans the next device: the page now shows another device's Assign button
  pg.view.key = 'FXP0BRW'; pg.view.data = { record: { serial: 'FXP0BRW' } };
  const other = assignBtn(); pg.ctx.document.querySelectorAll = (sel) => (sel === '[data-a="assign"]' ? [other] : sel === '[data-pend],[data-pend-wait]' ? [btn, other].filter((x) => x.hasAttribute('data-pend') || x.hasAttribute('data-pend-wait')) : []);
  pg.ctx.paintPending();
  q.resolve({}); await settle();
  assert.strictEqual(pg.ctx.S.pending.state, 'counting');
  assert.strictEqual(other.innerHTML, 'Assign…', 'the other device\'s button is untouched');
  assert.strictEqual(other.disabled, false, 'and not switched off');
  assert.match(pg.strip.innerHTML, /FXNKZQY: Assigned to Max/, 'the strip still names the device the change is about');
  assert.strictEqual(pg.ctx.hereNow(pg.ctx.S.pending), false);
});

test('a redraw puts the countdown back on the button: paintPending wears it on the new button of the same page', async () => {
  const btn = assignBtn(), pg = makePage([btn]);
  await pg.ctx.act(btn, 'Unassigned', () => Promise.resolve({ ok: true }), 'unassign', 0, null, 'FXNKZQY');
  await settle();
  const fresh = assignBtn(); // the page was drawn again: a new button, no countdown
  pg.ctx.document.querySelectorAll = (sel) => (sel === '[data-a="assign"]' ? [fresh] : []);
  pg.ctx.paintPending();
  assert.match(fresh.innerHTML, /Unassigned\. Click to undo\./);
  assert.strictEqual(fresh.getAttribute('data-pend'), String(pg.ctx.S.pending.id));
});

test('closing or reloading the page while a change is asking, counting down or being saved asks first; staying lets it carry on; with nothing pending there is no question', async () => {
  const btn = assignBtn(), pg = makePage([btn]);
  assert.strictEqual(pg.closeTab().asks, false, 'nothing pending: no question');
  let wrote = 0;
  await pg.ctx.act(btn, 'Assigned to Nelson', () => { wrote++; return Promise.resolve({ ok: true }); }, 'assign', 0, () => Promise.resolve({}), 'FXNKZQY');
  await settle();
  const left = pg.closeTab(); // the browser asks "Leave site?" and the person clicks Stay
  assert.strictEqual(left.asks, true);
  assert.match(left.event.returnValue, /counting down \(FXNKZQY: Assigned to Nelson\)/, 'it says which change');
  assert.strictEqual(wrote, 0, 'the change was written during the question');
  pg.fire(); await settle();
  assert.strictEqual(wrote, 1, 'the person stayed, so the change is written when the countdown ends');
  // a change whose call is out is still "unsaved" until the answer comes
  const slow = deferred(), b2 = assignBtn(), pg2 = makePage([b2]);
  await pg2.ctx.act(b2, 'Assigned', () => slow.promise, 'assign', 0, null, 'FXNKZQY');
  pg2.fire(); await settle();
  assert.strictEqual(pg2.closeTab().asks, true, 'being saved still asks');
  slow.resolve({ ok: true }); await settle();
  assert.strictEqual(pg2.closeTab().asks, false, 'a change that has been written is not a reason to ask');
});

test('leaving writes nothing: the page never writes while it unloads, and the Reload button sets "leaving" only after its own question', () => {
  assert.match(html, /If they leave, nothing is written/, 'the comment above the handler says what leaving does');
  assert.doesNotMatch(html, /beforeunload', function \(e?\) \{[^}]*commit\(/, 'the handler must not commit');
  assert.match(html, /Reload anyway\?'\)\) return;[^\n]*\n\s*S\.leaving = true;/, 'the Reload button sets it only after its question');
  const btn = assignBtn(), pg = makePage([btn]);
  pg.ctx.S.pending = { state: 'counting', what: 'FXNKZQY: Assigned' };
  assert.strictEqual(pg.closeTab().asks, true);
  pg.ctx.S.leaving = true; // what the Reload button sets once its own question is answered
  assert.strictEqual(pg.closeTab().asks, false);
});

test('an Audit fix is named by its finding\'s id, so a reload that shifts the list cannot move the countdown to the next row', () => {
  assert.match(html, /data-fix="' \+ esc\(f\.id \+ ':' \+ j\) \+ '"/);
  assert.doesNotMatch(html, /data-fix="' \+ i \+ ':' \+ j/);
  assert.match(html, /var key = btn\.getAttribute\('data-fix'\), cut = key\.lastIndexOf\(':'\), fid = key\.slice\(0, cut\);/);
  assert.match(html, /That finding is no longer in the list\. Nothing was written\./);
});

test('the stamp a change is checked against comes from the page that shows the device, whatever school it is at, and a stamp of "" counts (a device never changed since it was set up)', () => {
  const run = (S, serials, known) => vm.runInNewContext(cut('seen') + '; seen(serials, known)', { S, serials, known });
  const dev = (serial, updated) => ({ serial, updated });
  const plain = (o) => JSON.parse(JSON.stringify(o));
  // a device page: its own record
  assert.deepStrictEqual(plain(run({ view: { data: { record: { serial: 'FX1', updated: 'a' } } }, list: { devices: [dev('FX1', 'old')] } }, ['FX1'])), { FX1: 'a' });
  // a person's page: the stamps of the devices on it, though the school's list does not hold them
  assert.deepStrictEqual(plain(run({ view: { data: { devices: [dev('FX2', 'b'), dev('FX3', '')] } }, list: { devices: [] } }, ['FX2', 'FX3'])), { FX2: 'b', FX3: '' });
  // what a dialog read from the server when it opened beats everything the page held
  assert.deepStrictEqual(plain(run({ view: { data: { record: { serial: 'FX1', updated: 'a' } } }, list: null }, ['FX1'], { FX1: 'fresh' })), { FX1: 'fresh' });
  // a device nothing on the page knows has no stamp, and is not guessed at
  assert.deepStrictEqual(plain(run({ view: null, list: { devices: [] } }, ['FX9'])), {});
});

test('the Google Admin value column of the device page wraps its text, so the "differs" lines do not squeeze the column', () => {
  assert.match(html, /\.kv \.st \{[^}]*white-space: normal/);
  assert.doesNotMatch(html, /\.kv \.st \{[^}]*white-space: nowrap/);
});

test('moving on (another tab, Back, a scan, an Undo window) while a change counts down saves it at once and says so, never silently', async () => {
  const btn = assignBtn(), pg = makePage([btn]);
  let wrote = 0;
  await pg.ctx.act(btn, 'Assigned to Nelson', () => { wrote++; return Promise.resolve({ ok: true }); }, 'assign', 0, null, 'FXNKZQY');
  await pg.ctx.flushPending(); // what a tab, Back or Undo click calls
  assert.strictEqual(wrote, 1);
  assert.ok(pg.said.some((s) => /Saved now: FXNKZQY: Assigned to Nelson\. It did not wait out its countdown/.test(s)), pg.said.join(' / '));
  assert.strictEqual(pg.ctx.S.pending, null);
});

test('a run of changes (a class hand-out) reads the list and the open page once, after the last one, not after each', async () => {
  const b1 = assignBtn(), b2 = makeButton({ 'data-a': 'unassign' }, 'Unassign'), pg = makePage([b1, b2]);
  const refreshes = () => pg.said.filter((s) => s === 'refresh').length;
  await pg.ctx.act(b1, 'Assigned to Nelson', () => Promise.resolve({ ok: true }), 'assign', 0, null, 'FXNKZQY');
  await pg.ctx.act(b2, 'Unassigned', () => Promise.resolve({ ok: true }), 'unassign', 0, null, 'FXP0BRW'); // saves the first at once
  await settle();
  assert.strictEqual(refreshes(), 0, 'the list was read while another change was still waiting');
  pg.fire(); await settle(); // the second one's countdown ends
  assert.strictEqual(refreshes(), 1, 'read once, after the last change');
});
