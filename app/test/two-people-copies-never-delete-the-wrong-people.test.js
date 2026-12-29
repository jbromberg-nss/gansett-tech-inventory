// Round 2 architecture review M5. Copies.markFormer deletes People rows by their sheet row numbers. It read People before taking the
// lock, so a People write in between (a second People copy finishing at once, an admin's Remove manual user) shifted the rows and the
// deletes hit other, current people: they vanished from People with no Former_People row, and the person who left got a second one.
// It now reads People inside the lock that commits the deletes.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

function leavingInTheMiddle() {
  const app = runCopies(makeApp({ as: ADMIN }).schools(), ['people']);
  const people = app.rows('People').filter((p) => !p.email.startsWith('manual-'));
  const gone = people[Math.floor(people.length / 2)].email;
  const mem = app.ctx.FAKE_MEMORY_.gadminUsers;
  const k = mem.order.find((x) => JSON.parse(mem.json[x]).primaryEmail.toLowerCase() === gone);
  mem.order = mem.order.filter((x) => x !== k); delete mem.json[k];
  let clock = Date.parse('2026-12-10T07:00:00.000Z'); // the next night
  app.ctx.now_ = () => new Date(clock);
  return { app, people, gone };
}

// Runs `other` once, just before markFormer takes the lock: another execution's write lands between its read (if it read first) and its commit.
function beforeTheLock(app, other) {
  const S = app.ctx.Store, wl = S.withLock;
  let done = false;
  S.withLock = function (fn) { if (!done) { done = true; S.withLock = wl; other(); } return wl.call(S, fn); };
}

test('a second People copy finishing at once moves the person who left once, and nobody else leaves People', () => {
  const { app, people, gone } = leavingInTheMiddle();
  const C = app.ctx.Copies, mf = C.markFormer;
  let nested = false;
  C.markFormer = function (c) {
    if (!nested) { nested = true; beforeTheLock(app, () => mf.call(C, c)); } // the other run commits first
    return mf.call(C, c);
  };
  runCopies(app, ['people']);
  C.markFormer = mf;
  const left = new Set(app.rows('People').map((p) => p.email));
  assert.deepStrictEqual(people.map((p) => p.email).filter((e) => e !== gone && !left.has(e)), [], 'nobody else left People');
  assert.strictEqual(app.rows('Former_People').filter((p) => p.email === gone).length, 1, 'one Former_People row for the one who left');
  assert.ok(!left.has(gone), 'and they left People');
});

test('an admin removing a manual user while the copy decides who left does not shift the rows it deletes', () => {
  const { app, people, gone } = leavingInTheMiddle();
  assert.ok(app.call('addManualUser', { name: 'Visiting Driver', role: 'student', school: 'NPS' }).value, 'a manual user');
  const sh = app.gas.book.getSheetByName('People');
  const last = sh.rows.pop();
  sh.rows.splice(1, 0, last); // at the top of the tab: every row below it moves up one when they are removed
  const key = last[0];
  assert.ok(key.startsWith('manual-'));
  const C = app.ctx.Copies, mf = C.markFormer;
  let nested = false;
  C.markFormer = function (c) {
    if (!nested) { nested = true; beforeTheLock(app, () => { assert.ok(app.call('removeManualUser', key).value, 'removed'); }); }
    return mf.call(C, c);
  };
  runCopies(app, ['people']);
  C.markFormer = mf;
  const left = new Set(app.rows('People').map((p) => p.email));
  assert.deepStrictEqual(people.map((p) => p.email).filter((e) => e !== gone && !left.has(e)), [], 'nobody else left People');
  assert.strictEqual(app.rows('Former_People').filter((p) => p.email === gone).length, 1);
});
