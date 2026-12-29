// Rule 91 for Change role and for Audit's "Take L5 into the record": a number another device holds is said before the 10 s (7 s) wait,
// not after it. Server half: both entries are in the askable list and a refusal writes nothing. The page half (the order on screen,
// the question for the Audit fix) is in the browser self-test.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(TECH);
  app.ask = (fn, ...args) => app.call('askFirst', fn, args).value;
  app.snap = () => JSON.stringify([app.rows('Devices'), app.rows('Deleted_Devices'), app.rows('Log').length, app.rows('Waiting')]);
  return app;
}

test('Change role to a numbered role with a number another device holds is refused first, naming the holder; a free number is ready; nothing is written', () => {
  const app = fresh();
  const [holder] = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'library loaner' && d.number);
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person);
  const before = app.snap();
  const q = app.ask('setRole', spare.serial, 'library loaner', holder.number, {});
  assert.deepStrictEqual([q.ok, q.taken.number, q.taken.serial], [false, holder.number, holder.serial], JSON.stringify(q));
  const free = app.ask('setRole', spare.serial, 'library loaner', '', {});
  assert.strictEqual(free.ready, true, JSON.stringify(free));
  assert.strictEqual(app.snap(), before, 'asking wrote nothing');
  // the real call says the same thing, and still writes nothing
  const real = app.call('setRole', spare.serial, 'library loaner', holder.number, {}).value;
  assert.strictEqual(real.ok, false);
  assert.strictEqual(real.taken.serial, holder.serial);
  assert.strictEqual(app.snap(), before);
});

test('Audit "Take L5 into the record": a number another device holds is the "move the number" question first, then ready; nothing is written', () => {
  const app = fresh();
  const [a, b] = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'library loaner' && d.number);
  const before = app.snap();
  // the fix is exactly this call: setNumber(serial, number, {})
  const q = app.ask('setNumber', a.serial, b.number, {});
  assert.deepStrictEqual([q.ok, q.taken.serial], [false, b.serial]);
  assert.strictEqual(app.ask('setNumber', a.serial, b.number, { move: true }).ready, true);
  assert.strictEqual(app.snap(), before);
});

test('every change the page asks about first is a technician call, and Change role and Number are among them', () => {
  const app = fresh();
  const askable = Object.keys(app.ctx.Actions.ASKABLE_);
  ['setRole', 'setNumber', 'assignDevice'].forEach((n) => assert.ok(askable.includes(n), n + ' is asked first'));
  const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
  assert.match(html, /var ASKABLE = \{\};\s*\(BOOT\.askable \|\| \[\]\)\.forEach/, 'the page keeps no list of its own: it takes the server\'s (BOOT.askable)');
  const boot = JSON.parse(/var BOOT = (.*?);<\/script>/.exec(app.ctx.doGet({ parameter: {} }).getContent())[1].replace(/\\u003c/g, '<'));
  assert.deepStrictEqual(boot.askable.slice().sort(), askable.slice().sort(), 'the page is told which changes are asked first');
});

test('the page routes Audit\'s Take-number fix and Change role through the ask-first path, and Audit\'s Assign fix asks about the other device', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
  assert.match(html, /x\.fn === 'setNumber'\) return actAsking\(btn, x\.past, withTaken,/);
  assert.match(html, /actAsking\(btn, 'Now ' \+ ROLE_WORDS\[it\.k\],/);
  assert.match(html, /x\.fn === 'assignDevice'\) \{[^}]*actAsking\(btn, x\.past, withPersonal, call, '', doing, 7000, function \(\) \{ return addOthers\(\{ person: x\.args\[1\], serial: x\.args\[0\] \}, x\.known\); \}/);
});
