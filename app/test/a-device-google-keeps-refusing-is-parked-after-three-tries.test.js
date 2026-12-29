// A waiting write Google Admin refuses for one device's own reasons (a 400 or 404) is that device's trouble, not an outage: it does not count
// toward the run of failed writes that switches writes off, and after three tries the row is parked (nothing tries it again until a Retry)
// with its reason, and Audit says so. Five different devices that fail for the first time with a sign-in class answer (403) or no answer at
// all (5xx, a timeout) are an outage: they switch writes off, once. A row that fails again never counts again (ADR-0005 rule 72).
'use strict';

const assert = require('assert');
const { fresh, assigned, refuse, show } = require('./writes-helpers');

const MAIL = { alertEmails: 'alerts1@nssk12.org' };
const unassignAll = (app, list) => app.ok('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
const night = (app) => { app.tick(24 * 3600e3); app.ctx.GAdminQueue.kick(); app.drain(); };

test('five devices Google refuses with a 400 never switch writes off; each is parked after three tries and listed in Audit', () => {
  const app = fresh(MAIL);
  const list = assigned(app, 40), stuck = list.slice(0, 5).map((d) => d.serial);
  refuse(app, stuck, 400);
  unassignAll(app, list);
  app.drain();
  assert.ok(app.ctx.Actions.writes().on, 'five per-device refusals are no outage');
  assert.strictEqual(app.waiting().length, 5);
  assert.ok(app.waiting().every((w) => w.tries === '1' && /refused/i.test(w.error)));
  night(app); night(app);
  assert.ok(app.ctx.Actions.writes().on);
  assert.strictEqual(app.ctx.FakeControl.mail().length, 0, 'no email on any night');
  assert.ok(app.waiting().every((w) => w.tries === '3'));
  assert.strictEqual(app.ctx.GAdminQueue.list().parked, 5);
  const found = app.call('auditList', '').value.findings.filter((f) => f.check === 'parked');
  assert.deepStrictEqual(found.map((f) => f.serial).sort(), stuck.slice().sort());
  assert.match(found[0].text, /keeps refusing a write for .*parked/);
  assert.strictEqual(found[0].fixes[0].fn, 'retryGAdminWrite');
  // a fourth night does not try them again
  const before = app.ctx.FakeControl.callCount('gadmin', 'patchDevice');
  night(app);
  assert.strictEqual(app.ctx.FakeControl.callCount('gadmin', 'patchDevice') - before, 0);
  assert.ok(app.waiting().every((w) => w.tries === '3'));
});

test('Retry tries a parked device again from the record as it is now, and writes it once Google Admin takes it', () => {
  const app = fresh(MAIL);
  const list = assigned(app, 30), stuck = list.slice(0, 2).map((d) => d.serial);
  refuse(app, stuck, 400);
  unassignAll(app, list);
  app.drain(); night(app); night(app);
  assert.strictEqual(app.ctx.GAdminQueue.list().parked, 2);
  app.starts.length = 0; // Google Admin takes the writes now
  const r = app.ok('retryGAdminWrite', stuck);
  assert.strictEqual(r.done, 2);
  assert.strictEqual(app.waiting().length, 0);
  stuck.forEach((s) => assert.strictEqual(app.google(s).orgUnitPath, '/NPS/Students/Spares'));
  assert.ok(app.rows('Log').some((l) => l.action === 'Retry Google Admin writes' && l.serial === stuck[0]));
  assert.strictEqual(app.call('auditList', '').value.findings.filter((f) => f.check === 'parked').length, 0);
});

test('five different devices answered 403 for the first time switch writes off once; their later tries, and the nightly runs, do not switch them off again', () => {
  const app = fresh(MAIL);
  const list = assigned(app, 40);
  refuse(app, list.slice(0, 5).map((d) => d.serial), 403);
  unassignAll(app, list);
  app.drain();
  assert.strictEqual(app.ctx.Actions.writes().on, false);
  assert.strictEqual(app.ctx.FakeControl.mail().length, 1);
  for (let day = 2; day <= 5; day++) {
    app.tick(24 * 3600e3);
    app.ok('setGAdminWrites', true, '');
    app.drain();
    assert.ok(app.ctx.Actions.writes().on, 'day ' + day + ': an admin turned writes on and they stayed on');
  }
  assert.strictEqual(app.ctx.FakeControl.mail().length, 1, 'one email in all');
  assert.strictEqual(app.ctx.GAdminQueue.list().parked, 5);
});

test('a device that fails for the first time with a server error counts, one that has failed before does not', () => {
  const app = fresh({ failStop: '3' });
  const list = assigned(app, 30);
  unassignAll(app, list);
  app.fail('patchDevice', 503, 2);
  app.drain();
  assert.ok(app.ctx.Actions.writes().on, 'two failures do not reach three');
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0, 'the others were written: the run ended');
});
