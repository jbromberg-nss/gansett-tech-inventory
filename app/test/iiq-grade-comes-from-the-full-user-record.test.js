// IIQ's light list (POST /users/list) has twelve fields and no Grade, IsActive or IsDeleted; the full record (POST /users) has them. The people
// copy reads the full record, so a student's grade is IIQ's and not a guess from the email; the real layer keeps only the fields the tool uses.
// IIQ's reference could not be read, so an answer that is not what its staff posted is said plainly, and a list that comes with no Paging object is
// read until a page is short.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');
const { runCopies } = require('../local/app');

const AS = 'sdomenicali@nssk12.org';
const LIGHT = ['UserId', 'SiteId', 'Name', 'FirstName', 'LastName', 'Email', 'Username', 'SchoolIdNumber', 'LocationId', 'LocationName', 'RoleId', 'RoleName'];

function real(answer) {
  const app = makeApp({ seed: false, props: { SERVICES: 'real', IIQ_SITE: 'site', IIQ_SITE_ID: 's', IIQ_TOKEN: 't' } });
  const sent = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => { sent.push(url); const [code, body] = answer(url, req, sent.length); return { getResponseCode: () => code, getContentText: () => JSON.stringify(body), getHeaders: () => ({}) }; } };
  app.ctx.Utilities.sleep = () => {};
  return { S: app.ctx.Services, sent };
}
const users = (n, from) => Array.from({ length: n }, (_, i) => ({ UserId: 'u' + (from + i), Email: 'p' + (from + i) + '@x.org', Grade: '5', Username: 'secret-' + i, CreatedDate: '2020-01-01', Phone: '555', IsActive: true, IsDeleted: false }));

test('the people copy takes students\' grades from IIQ even though the light list has none', () => {
  const app = makeApp({ as: AS });
  runCopies(app);
  const grades = () => Object.fromEntries(app.rows('People').filter((p) => p.role === 'student').map((p) => [p.email, p.grade]));
  const before = grades();
  const iiq = app.ctx.Services.iiqUsers(), light = iiq.listUsers;
  iiq.listUsers = (o) => { const p = light(o); p.users = p.users.map((u) => Object.fromEntries(LIGHT.filter((k) => k in u).map((k) => [k, u[k]]))); return p; };
  runCopies(app, ['people']);
  const students = app.rows('People').filter((p) => p.role === 'student');
  assert.ok(students.filter((p) => p.gradeSource === 'IIQ').length > 400, 'most students have IIQ\'s grade');
  assert.strictEqual(Object.keys(before).filter((e) => before[e] !== grades()[e]).length, 0, 'no student\'s grade changed');
});

test('the full record is read with POST /users and cut to the fields the tool uses', () => {
  const r = real(() => [200, { Items: users(2, 0), Paging: { PageCount: 1 } }]);
  const page = r.S.iiqUsers().listUserRecords({ maxResults: 1000 });
  assert.match(r.sent[0], /\/api\/v1\.0\/users\?%24p=0&%24s=1000$/);
  assert.deepStrictEqual(Object.keys(page.users[0]).sort(), ['Email', 'FirstName', 'Grade', 'IsActive', 'IsDeleted', 'LastName', 'LocationName', 'RoleName', 'SchoolIdNumber', 'UserId']);
  assert.strictEqual(page.users[0].Grade, '5');
  assert.ok(!('Username' in page.users[0]) && !('Phone' in page.users[0]) && !('CreatedDate' in page.users[0]));
});

test('a Grade or a Location that comes as an object is read by its name', () => {
  const r = real(() => [200, { Items: [{ Email: 'a@x.org', Grade: { Name: '07' }, Location: { Name: 'Middle school' }, Role: { Name: 'Student' } }] }]);
  const u = r.S.iiqUsers().listUserRecords({}).users[0];
  assert.deepStrictEqual([u.Grade, u.LocationName, u.RoleName], ['07', 'Middle school', 'Student']);
});

test('with no Paging object the list is read until a page is short: 1,000 users do not stop it', () => {
  const r = real((url) => [200, { Items: /%24p=0/.test(url) ? users(1000, 0) : /%24p=1/.test(url) ? users(300, 1000) : [] }]);
  let token, total = 0, calls = 0;
  do { const p = r.S.iiqUsers().listUserRecords({ maxResults: 1000, pageToken: token }); total += p.users.length; token = p.nextPageToken; calls++; } while (token);
  assert.deepStrictEqual([total, calls], [1300, 2]);
});

test('a page that is exactly full and then empty ends with an empty page, not a loop', () => {
  const r = real((url) => [200, { Items: /%24p=0/.test(url) ? users(1000, 0) : [] }]);
  const a = r.S.iiqUsers().listUserRecords({ maxResults: 1000 });
  assert.strictEqual(a.nextPageToken, '1');
  assert.strictEqual(r.S.iiqUsers().listUserRecords({ maxResults: 1000, pageToken: '1' }).nextPageToken, undefined);
});

test('an answer with no Items list is read as no users and says what it had; an answer that is no object at all is an error', () => {
  [[{ Message: 'nope' }, 'Message'], [{ Item: { Users: [] } }, 'Item']].forEach(([body, key]) => {
    const r = real(() => [200, body]);
    const p = r.S.iiqUsers().listUserRecords({});
    assert.deepStrictEqual([p.users.length, p.nextPageToken, p.odd], [0, undefined, 'IIQ\u2019s answer had no Items list (its keys: ' + key + ').']);
  });
  assert.strictEqual(real(() => [200, { Items: [] }]).S.iiqUsers().listUserRecords({}).odd, undefined);
  [['', /was empty/], ['"text"', /not an object/], ['[1]', /not an object/]].forEach(([raw, re]) => {
    const app = makeApp({ seed: false, props: { SERVICES: 'real', IIQ_SITE: 'site', IIQ_SITE_ID: 's', IIQ_TOKEN: 't' } });
    app.ctx.UrlFetchApp = { fetch: () => ({ getResponseCode: () => 200, getContentText: () => raw, getHeaders: () => ({}) }) };
    assert.throws(() => app.ctx.Services.iiqUsers().listUserRecords({}), (e) => e.reason === 'unexpectedAnswer' && re.test(e.message));
  });
});

test('the IIQ request names its client as IIQ documents it', () => {
  const app = makeApp({ seed: false, props: { SERVICES: 'real', IIQ_SITE: 'site', IIQ_SITE_ID: 's', IIQ_TOKEN: 't' } });
  let h;
  app.ctx.UrlFetchApp = { fetch: (url, req) => { h = req.headers; return { getResponseCode: () => 200, getContentText: () => '{"Items":[]}', getHeaders: () => ({}) }; } };
  app.ctx.Services.iiqUsers().listUserRecords({});
  assert.strictEqual(h.Client, 'ApiClient');
});
