// What the page does with the server's questions that need a pick: the school question of a swap or triangle (one Move/Keep for each
// device, decision D6) and the Fill in box a refused change opens for a device with no school (rule 6; only a hand edit of the Sheet leaves one).
// The page's own code is cut out of Index.html and run against the real server code, with a stand-in for the technician's answers; the dialogs
// themselves are looked at in the browser self-test.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeApp, runCopies } = require('../local/app');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
function slice(from, to) {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a > 0 && b > a, 'Index.html no longer has ' + from.trim());
  return html.slice(a, b);
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const TECH = 'astella@nssk12.org';

// withPersonal and allOf as the page has them, asked through stand-ins for the dialogs.
function pageAsking(ask) {
  const ctx = { Object, Promise, askSuspended: ask.suspended, askSchool: ask.school, askPersonal: ask.personal, confirmBox: () => Promise.resolve(false) };
  vm.createContext(ctx);
  const code = slice('  function withPersonal(', '  function askSuspended(');
  vm.runInContext(code + '; this.withPersonal = withPersonal;', ctx);
  return ctx.withPersonal;
}

test('a swap of students at two schools is answered with one Move or Keep for each device, and each device is written as it was answered', async () => {
  const app = runCopies(makeApp({ as: TECH }));
  const P = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  const a = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && P[d.person] && P[d.person].role === 'student' && P[d.person].school === 'NPS' && P[d.person].suspended !== 'yes' && !d.warrantyEnd);
  const b = app.rows('Devices').find((d) => d.school === 'NHS' && d.role === 'assigned' && d.person && P[d.person] && P[d.person].role === 'student' && P[d.person].school === 'NHS' && P[d.person].suspended !== 'yes' && !d.warrantyEnd);
  assert.ok(a && b, 'the fixtures have an NPS and an NHS student with a device each');
  const asked = [];
  const withPersonal = pageAsking({
    school: (q) => { asked.push(plain(q)); return Promise.resolve({ schoolMoves: { [q.serial]: 'keep', [q.also[0].serial]: 'move' } }); },
  });
  const sent = [];
  const res = await withPersonal((extra) => { sent.push(plain(extra)); return Promise.resolve(app.call('swapDevices', a.serial, b.serial, extra).value); }, '', {});
  assert.strictEqual(asked.length, 1, 'one question names both devices');
  assert.deepStrictEqual(asked[0].also.map((x) => x.serial), [b.serial]);
  assert.deepStrictEqual(sent[1].schoolMoves, { [a.serial]: 'keep', [b.serial]: 'move' }, 'the answer carries one entry for each device the question named');
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const now = (s) => app.rows('Devices').find((d) => d.serial === s);
  assert.strictEqual(now(a.serial).school, 'NPS', 'the device answered Keep stays where it was');
  assert.strictEqual(now(b.serial).school, 'NPS', 'the device answered Move goes to its new user\'s school');
});

test('a second school question for another device keeps what was answered for the first', async () => {
  const withPersonal = pageAsking({
    school: (q) => Promise.resolve(q.serial === 'FXA' ? { schoolMoves: { FXA: 'keep' } } : { schoolMoves: { FXB: 'move' } }),
  });
  const seen = [];
  const questions = [{ ok: false, school: { serial: 'FXA', from: 'NPS', to: 'NHS', name: 'X' } }, { ok: false, school: { serial: 'FXB', from: 'NPS', to: 'NES', name: 'Y' } }];
  const res = await withPersonal((extra) => { seen.push(plain(extra)); return Promise.resolve(seen.length <= 2 ? questions[seen.length - 1] : { ok: true, message: 'Saved.' }); }, '', {});
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(seen[2].schoolMoves, { FXA: 'keep', FXB: 'move' });
});

test('a single device keeps the one answer, schoolMove, and Cancel writes nothing', async () => {
  const app = runCopies(makeApp({ as: TECH }));
  const lone = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person);
  const nhsKid = app.rows('People').find((p) => p.school === 'NHS' && p.role === 'student' && p.suspended !== 'yes');
  assert.ok(lone && nhsKid);
  const call = (extra) => Promise.resolve(app.call('assignDevice', lone.serial, nhsKid.email, extra).value);
  let q = null;
  const cancelled = await pageAsking({ school: (x) => { q = x; return Promise.resolve(null); } })(call, '', {});
  assert.ok(q && !q.also, 'one device, so no list of others');
  assert.strictEqual(cancelled.message, 'Nothing was written.');
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === lone.serial).person, '', 'Cancel wrote nothing');
  const sent = [];
  const done = await pageAsking({ school: () => Promise.resolve({ schoolMove: 'move' }) })((extra) => { sent.push(plain(extra)); return call(extra); }, '', {});
  assert.strictEqual(sent[1].schoolMove, 'move');
  assert.strictEqual(sent[1].schoolMoves, undefined);
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === lone.serial).school, 'NHS');
});

// openFill as the page has it, with the Fill in dialog and the page's own plumbing answered by stand-ins.
function pageFilling(app, dialog) {
  const shown = [];
  const ctx = {
    Object, Promise, shown, fail: () => () => { throw new Error('the call failed'); }, refresh: () => {}, seen: (serials) => ({ serials }),
    fillDialog: (x, save) => { shown.push(plain(x)); dialog(x, save); },
    run: (fn, ...args) => Promise.resolve(app.call(fn, ...args).value),
    withNumberMove: (call) => call({}), handle: (res) => { ctx.handled = plain(res); },
  };
  vm.createContext(ctx);
  vm.runInContext(slice('  function openFill(', '  function nameOf(') + '; this.openFill = openFill;', ctx);
  return ctx;
}

test('a change refused because the device has no school opens the Fill in box with the server\'s words, and Save fills it in', async () => {
  const app = runCopies(makeApp({ as: TECH }));
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'spare' && !x.person);
  app.byHand('Devices', d.serial, { school: '' }); // only a hand edit of the Sheet leaves a device without a school
  const refused = app.call('editDevice', d.serial, { notes: 'x' }).value;
  assert.strictEqual(refused.ok, false);
  assert.ok(refused.needFill, 'the refusal carries what the page needs to open the box: ' + JSON.stringify(plain(refused)));
  assert.strictEqual(refused.needFill.serial, d.serial);
  assert.deepStrictEqual(plain(refused.needFill.need), ['school']);
  let saved;
  const ctx = pageFilling(app, (x, save) => { saved = save({ school: 'NES' }); });
  ctx.openFill(plain(refused.needFill));
  await saved;
  assert.strictEqual(ctx.shown.length, 1);
  assert.deepStrictEqual(ctx.shown[0].need, ['school']);
  assert.match(ctx.shown[0].why, /^Pick its school first: /, 'the box leads with the server\'s words');
  assert.doesNotMatch(ctx.shown[0].why, /Fill in…/, 'the box is the Fill in, so it does not point at itself');
  assert.strictEqual(app.rows('Devices').find((x) => x.serial === d.serial).school, 'NES', 'Save wrote the school');
  assert.strictEqual(ctx.handled.ok, true, JSON.stringify(ctx.handled));
});
