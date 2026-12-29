// A nightly copy never replaces a good copy with an empty answer, or with one that lost more than a quarter overnight (Google devices, users,
// IIQ users, PDQ). The run deletes and moves nothing, ends "held" (lastGood and the row count stay), Status says why, the alert address gets a
// mail, Audit names the copy as old, and an admin may accept the smaller answer: the copy then runs again and takes what it reads.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function copied() {
  const app = makeApp({ as: ADMIN });
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.night = () => { clock += 86400000; };
  app.minute = () => { clock += 60000; };
  app.district({ alertEmails: 'admin1@nssk12.org' });
  runCopies(app);
  app.night();
  return app;
}
const status = (app, n) => app.call('status').value.copies.find((c) => c.name === n);
const F = (app, rule) => app.ctx.FakeControl.fail(Object.assign({ times: 99 }, rule));

test('Google answers no device: the copy keeps its devices, says so on Status and by mail, and Audit still has its findings', () => {
  const app = copied();
  const before = app.rows('GAdmin_Copy').length, good = status(app, 'gadminDevices');
  assert.ok(before > 500);
  F(app, { system: 'gadmin', method: 'listDevices', status: 'empty' });
  runCopies(app, ['gadminDevices']);
  assert.strictEqual(app.rows('GAdmin_Copy').length, before);
  const s = status(app, 'gadminDevices');
  assert.deepStrictEqual([s.state, s.lastGood, s.rows], ['held', good.lastGood, good.rows], 'old copy, old time, old count');
  assert.match(s.held, /Google Admin answered with no Chromebooks, and the copy holds \d+\. Nothing was deleted/);
  const mail = app.ctx.FakeControl.mail();
  assert.strictEqual(mail.length, 1);
  assert.match(mail[0].subject, /Google Admin devices copy kept its old data/);
  assert.match(mail[0].body, /Accept the smaller answer/);
  assert.doesNotMatch(mail[0].body, /@/, 'no address in the text');
  assert.ok(app.call('auditList', '').value.findings.some((f) => f.check === 'copyOld' && /kept its old data/.test(f.text)), 'Audit names the held copy');
});

test('a short answer (half the devices) is held too; one that loses a few (under a quarter) is not', () => {
  const app = copied();
  const before = app.rows('GAdmin_Copy').length;
  F(app, { system: 'gadmin', method: 'listDevices', status: 'short', keep: 0.5 });
  runCopies(app, ['gadminDevices']);
  assert.strictEqual(app.rows('GAdmin_Copy').length, before, 'nothing deleted');
  assert.match(status(app, 'gadminDevices').held, /answered with \d+ Chromebooks and the copy holds \d+: \d+ fewer, more than a quarter/);
  app.ctx.FakeControl.clearFailures();
  app.night();
  F(app, { system: 'gadmin', method: 'listDevices', status: 'short', keep: 0.9 });
  runCopies(app, ['gadminDevices']);
  assert.ok(app.rows('GAdmin_Copy').length < before, 'a tenth gone is a normal night');
  assert.strictEqual(status(app, 'gadminDevices').state, 'ok');
  assert.strictEqual(status(app, 'gadminDevices').held, '');
});

test('Accept the smaller answer: the copy runs again and takes what it reads, then says ok', () => {
  const app = copied();
  F(app, { system: 'gadmin', method: 'listDevices', status: 'empty' });
  runCopies(app, ['gadminDevices']);
  assert.strictEqual(status(app, 'gadminDevices').state, 'held');
  const r = app.call('runCopy', 'gadminDevices', true);
  assert.ifError(r.error);
  runCopies(app, []);
  assert.strictEqual(app.rows('GAdmin_Copy').length, 0, 'the answer was nothing, and was accepted');
  const s = status(app, 'gadminDevices');
  assert.deepStrictEqual([s.state, s.held, s.rows], ['ok', '', 0]);
});

test('only an admin may accept: a technician is refused', () => {
  const app = copied();
  assert.match(app.as('astella@nssk12.org').call('runCopy', 'pdqDevices', true).error, /Only admins/);
});

test('a run that was not accepted does not carry the acceptance to the next night', () => {
  const app = copied();
  F(app, { system: 'pdq', method: 'listDevices', status: 'empty' });
  app.call('runCopy', 'pdqDevices', true);
  runCopies(app, []);
  assert.strictEqual(app.rows('PDQ_Copy').length, 0);
  app.ctx.FakeControl.clearFailures();
  app.night();
  runCopies(app, ['pdqDevices']);
  const n = app.rows('PDQ_Copy').length;
  assert.ok(n > 10);
  app.night();
  F(app, { system: 'pdq', method: 'listDevices', status: 'empty' });
  runCopies(app, ['pdqDevices']);
  assert.strictEqual(app.rows('PDQ_Copy').length, n);
  assert.strictEqual(status(app, 'pdqDevices').state, 'held');
});

test('PDQ answers nothing, or a third: held', () => {
  const app = copied();
  const before = app.rows('PDQ_Copy').length;
  F(app, { system: 'pdq', method: 'listDevices', status: 'short', keep: 0.3 });
  runCopies(app, ['pdqDevices']);
  assert.strictEqual(app.rows('PDQ_Copy').length, before);
  assert.match(status(app, 'pdqDevices').held, /PDQ answered with \d+ devices and the copy holds \d+/);
});

test('Google answers no organizational unit: the whole device copy is held, so Audit\'s OU check keeps its list', () => {
  const app = copied();
  const ous = app.rows('OU_Copy').length, devs = app.rows('GAdmin_Copy').length;
  assert.ok(ous > 3);
  F(app, { system: 'gadmin', method: 'listOrgUnits', status: 'empty' });
  runCopies(app, ['gadminDevices']);
  assert.deepStrictEqual([app.rows('OU_Copy').length, app.rows('GAdmin_Copy').length], [ous, devs]);
  assert.match(status(app, 'gadminDevices').held, /no organizational units/);
});

test('IIQ answers no user: the people copy writes nothing, so no student\'s grade or school turns into a guess', () => {
  const app = copied();
  const before = JSON.stringify(plain(app.rows('People')));
  F(app, { system: 'iiqUsers', method: 'listUserRecords', status: 'empty' });
  runCopies(app, ['people']);
  assert.strictEqual(JSON.stringify(plain(app.rows('People'))), before, 'People is as it was');
  const s = status(app, 'people');
  assert.strictEqual(s.state, 'held');
  assert.match(s.held, /IIQ answered with no users, and the last good copy read \d+/);
  app.ctx.FakeControl.clearFailures();
  app.night();
  F(app, { system: 'iiqUsers', method: 'listUserRecords', status: 'short', keep: 0.5 });
  runCopies(app, ['people']);
  assert.strictEqual(JSON.stringify(plain(app.rows('People'))), before);
  assert.match(status(app, 'people').held, /IIQ answered with \d+ users and the last good copy read \d+: more than a quarter fewer/);
});

test('Google lists no user, or half of them: nobody becomes a former person, and the copy is held', () => {
  const app = copied();
  const people = app.rows('People').length;
  F(app, { system: 'gadmin', method: 'listUsers', status: 'short', keep: 0.5 });
  runCopies(app, ['people']);
  assert.strictEqual(app.rows('Former_People').length, 0);
  assert.strictEqual(app.rows('People').length, people);
  const s = status(app, 'people');
  assert.strictEqual(s.state, 'held');
  assert.match(s.held, /\d+ accounts are gone from Google Admin\u2019s user list \(\d+ people in the copy\), more than a quarter, so nobody was marked as former/);
  assert.match(app.ctx.FakeControl.mail().pop().subject, /Users \(Google Admin and IIQ\) copy kept its old data/);
});

test('accepting the smaller user list moves the missing people to Former_People', () => {
  const app = copied();
  const people = app.rows('People').filter((p) => p.role !== 'manual').length;
  F(app, { system: 'gadmin', method: 'listUsers', status: 'short', keep: 0.5 });
  runCopies(app, ['people']);
  assert.strictEqual(status(app, 'people').state, 'held');
  app.call('runCopy', 'people', true);
  runCopies(app, []);
  assert.ok(app.rows('Former_People').length > people / 4, 'the missing half left the list');
  assert.strictEqual(status(app, 'people').state, 'ok');
});

test('the page that waits for a user-list refresh is told why it kept the old list', () => {
  const app = copied();
  F(app, { system: 'iiqUsers', method: 'listUserRecords', status: 'empty' });
  runCopies(app, ['people']);
  const u = app.call('usersStatus').value;
  assert.deepStrictEqual([u.running, u.failed], [false, false], 'held is not failed: the page says why in its own words');
  assert.match(u.held, /IIQ answered with no users/);
});

test('a first run that reads nothing is held too, so a role that covers no OU shows on Status the first night', () => {
  const app = makeApp({ as: ADMIN });
  F(app, { system: 'gadmin', method: 'listDevices', status: 'empty' });
  runCopies(app, ['gadminDevices']);
  assert.strictEqual(status(app, 'gadminDevices').state, 'held');
  assert.match(status(app, 'gadminDevices').held, /answered with no Chromebooks\. Nothing was deleted/);
});

test('one alert mail a day for a held copy, like a failed one', () => {
  const app = copied();
  F(app, { system: 'pdq', method: 'listDevices', status: 'empty' });
  runCopies(app, ['pdqDevices']);
  app.minute();
  runCopies(app, ['pdqDevices']);
  assert.strictEqual(app.ctx.FakeControl.mail().filter((m) => /PDQ devices copy kept/.test(m.subject)).length, 1);
});

test('after a clean-up in Google (a third of the accounts deleted) the copy stays held night after night, never "ok", until an admin accepts: then everyone gone, a later leaver too, becomes former', () => {
  const app = copied();
  const gadmin = app.ctx.Services.gadmin(), real = gadmin.listUsers;
  const gone = new Set();
  gadmin.listUsers = (o) => { const p = real(o); p.users = p.users.filter((u) => !gone.has(u.primaryEmail)); return p; };
  const people = app.rows('People').filter((p) => p.role !== 'manual');
  people.filter((p, i) => i % 3 === 0 && p.email !== ADMIN).forEach((p) => gone.add(p.email));
  const clean = gone.size;
  for (let night = 0; night < 5; night++) { runCopies(app, ['people']); app.night(); }
  assert.strictEqual(app.rows('Former_People').length, 0, 'held: nobody moves');
  const s = status(app, 'people');
  assert.strictEqual(s.state, 'held', 'never "ok" while it holds');
  assert.match(s.held, new RegExp(clean + ' accounts are gone from Google Admin'));
  assert.ok(app.call('auditList', '').value.findings.some((f) => f.check === 'copyOld' && /Users \(Google Admin and IIQ\) copy kept its old data/.test(f.text)), 'an Audit finding stays open while it holds');
  // one more person leaves while it holds
  const later = people.find((p, i) => i % 3 === 1 && p.email !== ADMIN).email;
  gone.add(later);
  runCopies(app, ['people']); app.night();
  assert.strictEqual(app.rows('Former_People').length, 0);
  app.call('runCopy', 'people', true);
  runCopies(app, []);
  const former = new Set(app.rows('Former_People').map((f) => f.email));
  assert.strictEqual(former.size, clean + 1);
  assert.ok(former.has(later), 'the leaver found while it held is handled too');
  assert.ok(!app.rows('People').some((p) => former.has(p.email)));
  assert.strictEqual(status(app, 'people').state, 'ok');
  // and the guard works again: the next ordinary leaver is marked former by an ordinary night, with no click
  const next = app.rows('People').find((p) => p.role !== 'manual' && p.email !== ADMIN).email;
  gone.add(next);
  app.night();
  runCopies(app, ['people']);
  assert.ok(app.rows('Former_People').some((f) => f.email === next), 'one leaver is an ordinary night');
  assert.strictEqual(status(app, 'people').state, 'ok');
});
