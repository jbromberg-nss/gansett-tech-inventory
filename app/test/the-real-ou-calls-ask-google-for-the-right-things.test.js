// RealServices' OU calls (read only: the tool creates no OU, rules 47 and 52; the manifest test and fakes.test.js check there is no creating call) are
// used by the summer checklist and the nightly OU copy. Nothing in the suite reached them, so a wrong path or parent field would first show on the real Google. Run here against a recording UrlFetchApp.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

function real(answer) {
  const app = makeApp({ seed: false, props: { SERVICES: 'real' } });
  const sent = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => {
    sent.push({ url, method: req.method, body: req.payload ? (typeof req.payload === 'string' ? JSON.parse(req.payload) : req.payload) : undefined });
    const [code, body] = answer(url, req);
    return { getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)), getHeaders: () => ({}) };
  } };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  return { gadmin: app.ctx.Services.gadmin(), sent };
}
const O = 'https://admin.googleapis.com/admin/directory/v1/customer/my_customer/orgunits';
const params = (url) => Object.fromEntries(new URL(url).searchParams);
const plain = (x) => JSON.parse(JSON.stringify(x));

test('listing OUs asks for every OU under the root of the district, and answers the list', () => {
  const { gadmin, sent } = real(() => [200, { organizationUnits: [{ orgUnitPath: '/NPS' }, { orgUnitPath: '/NPS/Students' }] }]);
  const r = gadmin.listOrgUnits({ orgUnitPath: '/', type: 'all' });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].method, 'GET');
  assert.strictEqual(sent[0].url.split('?')[0], O, 'the customer\'s orgunits list');
  assert.deepStrictEqual(params(sent[0].url), { orgUnitPath: '/', type: 'all' }, 'from the root, the whole tree (type all): "children" would list one level');
  assert.deepStrictEqual(plain(r.organizationUnits).map((o) => o.orgUnitPath), ['/NPS', '/NPS/Students']);
  gadmin.listOrgUnits({ orgUnitPath: '/' });
  assert.strictEqual(params(sent[1].url).type, 'all', 'no type given: the whole tree');
  const none = real(() => [200, {}]);
  assert.deepStrictEqual(plain(none.gadmin.listOrgUnits({ orgUnitPath: '/', type: 'all' })), { organizationUnits: [] }, 'a district with no OU answers an empty list');
});

test('reading one OU by path or by ID asks for that OU, and a missing one is answered as nothing', () => {
  const a = real(() => [200, { orgUnitPath: '/NPS' }]);
  a.gadmin.getOrgUnit('/NPS/Students');
  assert.strictEqual(a.sent[0].url.split('?')[0], O + '/NPS/Students');
  a.gadmin.getOrgUnit('id:abc');
  assert.strictEqual(a.sent[1].url.split('?')[0], O + '/id%3Aabc');
  const m = real(() => [404, { error: { status: 'NOT_FOUND', message: 'Org unit not found' } }]);
  assert.strictEqual(m.gadmin.getOrgUnit('/Nope'), null);
});
