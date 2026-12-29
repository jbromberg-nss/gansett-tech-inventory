// Management -> Status -> Test connections: each system says what it read, and one that answers but shows the tool nothing (a role that covers
// no OU, an IIQ record with no Grade) is not "Answered": it fails, in words.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const by = (app) => Object.fromEntries(app.call('testConnections').value.results.map((r) => [r.system, r]));

test('on the fakes every system answers and says how much it read', () => {
  const app = makeApp({ as: ADMIN });
  const r = by(app);
  Object.keys(r).forEach((k) => assert.strictEqual(r[k].ok, true, k + ': ' + r[k].text));
  assert.match(r['Google Admin devices'].text, /^Answered: read 100 Chromebooks on the first page; more follow\.$/);
  assert.match(r['Google Admin users'].text, /^Answered: read 100 users on the first page; more follow\.$/);
  assert.match(r['PDQ'].text, /^Answered: read \d+ devices/);
  assert.match(r['IIQ users'].text, /^Answered: read 100 user records on the first page; more follow\.$/);
});

test('Google answers but shows no Chromebook and no user: not "Answered"', () => {
  const app = makeApp({ as: ADMIN });
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'listDevices', status: 'empty' });
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'listUsers', status: 'empty' });
  const r = by(app);
  assert.strictEqual(r['Google Admin devices'].ok, false);
  assert.match(r['Google Admin devices'].text, /shows the tool no Chromebook: the tool account.s role may cover no OU/);
  assert.strictEqual(r['Google Admin users'].ok, false);
  assert.match(r['Google Admin users'].text, /shows the tool no user/);
});

test('PDQ and IIQ that list nothing fail; an IIQ whose student records carry no Grade fails and says grades would be guessed', () => {
  const app = makeApp({ as: ADMIN });
  app.ctx.FakeControl.fail({ system: 'pdq', method: 'listDevices', status: 'empty' });
  app.ctx.FakeControl.fail({ system: 'iiqUsers', method: 'listUserRecords', status: 'empty' });
  const r = by(app);
  assert.match(r['PDQ'].text, /lists no device: check that the key may read devices/);
  assert.match(r['IIQ users'].text, /lists no user: check the token and the site ID/);
  const noGrade = makeApp({ as: ADMIN });
  const iiq = noGrade.ctx.Services.iiqUsers(), records = iiq.listUserRecords;
  iiq.listUserRecords = (o) => { const p = records(o); p.users = p.users.map((u) => { const c = Object.assign({}, u); delete c.Grade; return c; }); return p; };
  const g = by(noGrade)['IIQ users'];
  assert.strictEqual(g.ok, false);
  assert.match(g.text, /carry no Grade for any of the \d+ students among them: grades would be guessed from the email/);
});

test('the people copy says on Status when IIQ\'s records carry no Grade or no IsActive, and still copies', () => {
  const app = makeApp({ as: ADMIN });
  const iiq = app.ctx.Services.iiqUsers(), records = iiq.listUserRecords;
  iiq.listUserRecords = (o) => { const p = records(o); p.users = p.users.map((u) => { const c = Object.assign({}, u); delete c.Grade; delete c.IsActive; delete c.IsDeleted; return c; }); return p; };
  runCopies(app, ['people']);
  const s = app.ctx.Copies.status('people');
  assert.strictEqual(s.state, 'ok');
  assert.match(s.note, /carry no Grade for any of its \d+ students, so their grades are guessed from the class year in the email/);
  assert.match(s.note, /neither IsActive nor IsDeleted/);
  assert.ok(app.rows('People').some((p) => p.role === 'student' && p.gradeSource === 'guessed'));
  const page = app.call('status').value.copies.find((c) => c.name === 'people');
  assert.strictEqual(page.note, s.note);
  iiq.listUserRecords = records;
  runCopies(app, ['people']);
  assert.strictEqual(app.ctx.Copies.status('people').note, '', 'the note clears when IIQ answers with grades again');
});

test('Dell: an answer that is not a list of assets is said plainly, never read as "no warranty"', () => {
  const app = makeApp({ seed: false, props: { SERVICES: 'real', DELL_CLIENT_ID: 'c', DELL_CLIENT_SECRET: 's' } });
  const answer = { token: [200, { access_token: 't' }], assets: [200, { message: 'quota' }] };
  app.ctx.UrlFetchApp = { fetch: (url) => { const a = /token$/.test(url) ? answer.token : answer.assets; return { getResponseCode: () => a[0], getContentText: () => JSON.stringify(a[1]), getHeaders: () => ({}) }; } };
  assert.throws(() => app.ctx.Services.dell().getWarranties(['ABC1234']), (e) => e.reason === 'unexpectedAnswer' && /not a list of assets/.test(e.message));
  answer.assets = [200, [{ entitlements: [] }]];
  assert.throws(() => app.ctx.Services.dell().getWarranties(['ABC1234']), /has no serviceTag/);
  answer.token = [200, { not_a_token: 1 }];
  const fresh = makeApp({ seed: false, props: { SERVICES: 'real', DELL_CLIENT_ID: 'c', DELL_CLIENT_SECRET: 's' } });
  fresh.ctx.UrlFetchApp = { fetch: () => ({ getResponseCode: () => 200, getContentText: () => '{"x":1}', getHeaders: () => ({}) }) };
  assert.throws(() => fresh.ctx.Services.dell().getWarranties(['ABC1234']), /without a token/);
});

test('Dell: a key refused in the form is tried once as a Basic header, and both refusals say the key was refused', () => {
  const app = makeApp({ seed: false, props: { SERVICES: 'real', DELL_CLIENT_ID: 'id', DELL_CLIENT_SECRET: 'secret' } });
  const sent = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => {
    sent.push({ url, req });
    const basic = req.headers && req.headers.Authorization;
    if (/token$/.test(url)) return { getResponseCode: () => (basic ? 200 : 401), getContentText: () => '{"access_token":"t"}', getHeaders: () => ({}) };
    return { getResponseCode: () => 200, getContentText: () => '[{"serviceTag":"ABC1234","entitlements":[]}]', getHeaders: () => ({}) };
  } };
  assert.strictEqual(app.ctx.Services.dell().getWarranties(['ABC1234']).length, 1);
  assert.strictEqual(sent[0].req.payload.client_id, 'id');
  assert.strictEqual(sent[1].req.headers.Authorization, 'Basic ' + Buffer.from('id:secret').toString('base64'));
  assert.strictEqual(sent[1].req.payload.client_secret, undefined, 'the secret is not also in the form');
  const bad = makeApp({ seed: false, props: { SERVICES: 'real', DELL_CLIENT_ID: 'id', DELL_CLIENT_SECRET: 'secret' } });
  bad.ctx.UrlFetchApp = { fetch: () => ({ getResponseCode: () => 401, getContentText: () => '{}', getHeaders: () => ({}) }) };
  assert.throws(() => bad.ctx.Services.dell().getWarranties(['ABC1234']), /Dell.*the key was refused/);
});

test('every fake can answer empty, short, 403 rate limit, 403 refused, 429 and 5xx, and Dell\'s fake takes failure rules too', () => {
  const app = makeApp({ as: ADMIN });
  const F = app.ctx.FakeControl, S = app.ctx.Services;
  const attempt = (rule, fn) => { F.clearFailures(); F.fail(rule); try { return { ok: fn() }; } catch (e) { return { status: e.status, reason: e.reason }; } };
  const calls = {
    gadmin: () => S.gadmin().listDevices({ maxResults: 300 }).chromeosdevices.length,
    pdq: () => S.pdq().listDevices({ maxResults: 100 }).data.length,
    meraki: () => S.meraki().listNetworks().length,
    iiqUsers: () => S.iiqUsers().listUserRecords({ maxResults: 1000 }).users.length,
    dell: () => S.dell().getWarranties(['ABC1234', 'DEF5678']).length
  };
  const methods = { gadmin: 'listDevices', pdq: 'listDevices', meraki: 'listNetworks', iiqUsers: 'listUserRecords', dell: 'getWarranties' };
  Object.keys(methods).forEach((sys) => {
    const m = methods[sys];
    assert.ok(attempt({ system: sys, method: m, status: 'empty' }, calls[sys]).ok === 0, sys + ' empty');
    const short = attempt({ system: sys, method: m, status: 'short', keep: 0.5 }, calls[sys]).ok;
    F.clearFailures();
    const full = calls[sys]();
    assert.ok(short < full || full <= 1, sys + ' short ' + short + ' of ' + full);
    assert.deepStrictEqual(Object.keys(attempt({ system: sys, method: m, status: 429 }, calls[sys])), ['status', 'reason'], sys + ' 429');
    assert.strictEqual(attempt({ system: sys, method: m, status: 503 }, calls[sys]).status, 503, sys + ' 5xx');
    assert.strictEqual(attempt({ system: sys, method: m, status: 403, reason: 'forbidden' }, calls[sys]).reason, 'forbidden', sys + ' refused');
    assert.strictEqual(attempt({ system: sys, method: m, status: 403 }, calls[sys]).status, 403, sys + ' 403');
  });
  F.clearFailures();
  assert.strictEqual(attempt({ system: 'gadmin', method: 'listDevices', status: 403 }, calls.gadmin).reason, 'userRateLimitExceeded', 'GAdmin\'s 403 is a rate limit unless a reason says otherwise');
});
