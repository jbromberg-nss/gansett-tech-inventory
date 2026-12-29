// The real layers, against a recording UrlFetchApp: each request's method,
// URL, headers and body, and how answers (paging, 404, 429, redirects,
// refusals) come back through the shared interface. No network.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

function real(props, answer) {
  const app = makeApp({ seed: false, props: Object.assign({ SERVICES: 'real' }, props) });
  const sent = [];
  const slept = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => {
    sent.push({ url, method: req.method, headers: req.headers, body: req.payload ? (typeof req.payload === 'string' ? JSON.parse(req.payload) : req.payload) : undefined });
    const [code, body, headers] = answer(url, req, sent.length);
    return { getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)), getHeaders: () => headers || {} };
  } };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  app.ctx.Utilities.sleep = (ms) => slept.push(ms);
  return { S: app.ctx.Services, sent, slept };
}
const plain = (x) => JSON.parse(JSON.stringify(x)); // objects from the vm realm
const D = 'https://admin.googleapis.com/admin/directory/v1/customer/my_customer/devices/chromeos';

test('GAdmin: getDevice keeps only the exact serial; list pages pass through', () => {
  const { S, sent } = real({}, (url) => url.includes('query=id')
    ? [200, { chromeosdevices: [{ serialNumber: '5CD1234X', deviceId: 'a' }, { serialNumber: '5CD1234', deviceId: 'b' }] }]
    : [200, { chromeosdevices: [{ serialNumber: '1' }], nextPageToken: 'n2' }]);
  assert.strictEqual(S.gadmin().getDevice('5cd1234').deviceId, 'b');
  assert.strictEqual(sent[0].url, D + '?query=id%3A5CD1234&projection=FULL&maxResults=100');
  assert.strictEqual(sent[0].headers.Authorization, 'Bearer tok');
  const page = S.gadmin().listDevices({ maxResults: 300, pageToken: 'p1' });
  assert.deepStrictEqual(plain(page), { chromeosdevices: [{ serialNumber: '1' }], nextPageToken: 'n2' });
  assert.strictEqual(sent[1].url, D + '?maxResults=300&pageToken=p1&projection=FULL');
});

test('GAdmin: patch sends only the four fields, by device ID', () => {
  const { S, sent } = real({}, (url, req) => req.method === 'GET' ? [200, { chromeosdevices: [{ serialNumber: '5CD1', deviceId: 'dev 1' }] }] : [200, { notes: 'x' }]);
  S.gadmin().patchDevice('5CD1', { notes: 'x', annotatedUser: '', orgUnitPath: '/NPS' });
  assert.strictEqual(sent[1].method, 'PATCH');
  assert.strictEqual(sent[1].url, D + '/dev%201?projection=FULL');
  assert.deepStrictEqual(plain(sent[1].body), { annotatedUser: '', notes: 'x' });
});

test('GAdmin: moves go 50 a call; 4xx is refused, 5xx unknown, a missing serial refused', () => {
  const serials = Array.from({ length: 60 }, (_, i) => '5CD' + String(i).padStart(3, '0'));
  let posts = 0;
  const { S, sent } = real({}, (url, req) => {
    if (req.method === 'GET') {
      const s = decodeURIComponent(url.split('id%3A')[1].split('&')[0]);
      return [200, { chromeosdevices: s === '5CD059' ? [] : [{ serialNumber: s, deviceId: 'id' + s }] }];
    }
    posts++;
    return posts === 1 ? [204] : [503, { error: { status: 'UNAVAILABLE' } }];
  });
  const out = S.gadmin().moveDevices(serials, '/NPS/Students/2034');
  const post = sent.filter((r) => r.method === 'POST');
  assert.strictEqual(post.length, 4, 'the second call, answered 503, is sent again twice (the same OU again does no harm)');
  assert.strictEqual(post[0].url, D + '/moveDevicesToOu?orgUnitPath=%2FNPS%2FStudents%2F2034');
  assert.strictEqual(post[0].body.deviceIds.length, 50);
  const by = Object.fromEntries(out.map((r) => [r.serial, r.result]));
  assert.strictEqual(by['5CD000'], 'done');
  assert.strictEqual(by['5CD055'], 'unknown');
  assert.strictEqual(by['5CD059'], 'refused');
  assert.strictEqual(out.length, 60);
});

test('GAdmin: deprovision uses batchChangeStatus with the reason; a per-device error is refused', () => {
  const { S, sent } = real({}, (url, req) => req.method === 'GET'
    ? [200, { chromeosdevices: [{ serialNumber: '5CD1', deviceId: 'd1', status: 'ACTIVE' }] }]
    : [200, { changeChromeOsDeviceStatusResults: [{ deviceId: 'd1', error: { code: 400, message: 'already' } }] }]);
  assert.throws(() => S.gadmin().deprovisionDevice('5CD1', 'retiring_device'), (e) => e.status === 400 && /deprovision was refused/.test(e.message));
  assert.strictEqual(sent[1].url, D + ':batchChangeStatus');
  assert.deepStrictEqual(plain(sent[1].body), { deviceIds: ['d1'], changeChromeOsDeviceStatusAction: 'CHANGE_CHROME_OS_DEVICE_STATUS_ACTION_DEPROVISION', deprovisionReason: 'DEPROVISION_REASON_RETIRING_DEVICE' });
});

test('GAdmin: a write given the device ID getDevice found is one HTTP call; without it each write searches first (review B1)', () => {
  const answer = (url, req) => req.method === 'GET'
    ? [200, { chromeosdevices: [{ serialNumber: '5CD1', deviceId: 'd1', status: 'ACTIVE' }] }]
    : [200, { changeChromeOsDeviceStatusResults: [{ deviceId: 'd1' }] }];
  const count = (call) => { const r = real({}, answer); call(r.S.gadmin()); return r.sent.map((x) => x.method + ' ' + x.url.replace(D, '').split('?')[0]); };
  assert.deepStrictEqual(count((g) => g.patchDevice('5CD1', { notes: 'x' }, 'd1')), ['PATCH /d1']);
  assert.deepStrictEqual(count((g) => g.patchDevice('5CD1', { notes: 'x' })), ['GET ', 'PATCH /d1']);
  assert.deepStrictEqual(count((g) => g.moveDevices(['5CD1'], '/NPS/Spares', { '5CD1': 'd1' })), ['POST /moveDevicesToOu']);
  assert.deepStrictEqual(count((g) => g.moveDevices(['5CD1'], '/NPS/Spares')), ['GET ', 'POST /moveDevicesToOu']);
  assert.deepStrictEqual(count((g) => assert.strictEqual(g.deprovisionDevice('5CD1', 'retiring_device', 'd1').status, 'DEPROVISIONED')), ['POST :batchChangeStatus']);
  assert.deepStrictEqual(count((g) => g.deprovisionDevice('5CD1', 'retiring_device')), ['GET ', 'POST :batchChangeStatus', 'GET ']);
});

test('GAdmin: moves for devices whose ID is known search only for the others', () => {
  const r = real({}, (url, req) => req.method === 'GET'
    ? [200, { chromeosdevices: [{ serialNumber: '5CD2', deviceId: 'd2' }] }]
    : [204]);
  const out = r.S.gadmin().moveDevices(['5CD1', '5CD2'], '/NPS/Spares', { '5CD1': 'd1' });
  assert.deepStrictEqual(r.sent.map((x) => x.method), ['GET', 'POST']);
  assert.deepStrictEqual(plain(r.sent[1].body), { deviceIds: ['d1', 'd2'] });
  assert.deepStrictEqual(plain(out.map((x) => x.result)), ['done', 'done']);
});

test('GAdmin: a missing user is null; org units by path', () => {
  const { S, sent } = real({}, (url) => url.includes('/users/') ? [404, { error: { status: 'NOT_FOUND' } }] : [200, { orgUnitPath: '/NPS/Students' }]);
  assert.strictEqual(S.gadmin().getUser('nobody@nssk12.org'), null);
  S.gadmin().getOrgUnit('/NPS/Students/Class of 2034');
  assert.strictEqual(sent[1].url, 'https://admin.googleapis.com/admin/directory/v1/customer/my_customer/orgunits/NPS/Students/Class%20of%202034');
});

test('PDQ: current API with its version header; records flattened; the cursor becomes the page token', () => {
  const { S, sent } = real({ PDQ_KEY: 'k' }, () => [200, { data: [{ id: 'dvc_1', attributes: { serialNumber: '5CD1', name: 'NPS7420-X', lastUser: 'DISTRICT\\x', lastCheckinTime: '2026-12-10T08:00:00Z', macAddress: 'AA' } }],
    links: { next: '/api/devices?page%5Bafter%5D=c2&page%5Bsize%5D=100' } }]);
  const page = S.pdq().listDevices({ maxResults: 100 });
  assert.strictEqual(sent[0].url, 'https://app.pdq.com/api/devices?page%5Bsize%5D=100');
  assert.deepStrictEqual(plain(sent[0].headers), { Authorization: 'Bearer k', 'x-pdq-api-version': '2026-10-20' });
  assert.strictEqual(page.nextPageToken, 'c2');
  assert.strictEqual(page.data[0].serialNumber, '5CD1');
  assert.strictEqual(page.data[0].lastSeenAt, '2026-12-10T08:00:00Z');
  S.pdq().listDevices({ pageToken: 'c2' });
  assert.match(sent[1].url, /page%5Bafter%5D=c2$/);
});

test('Meraki: 404 is "not seen"; 429 waits Retry-After; a redirect keeps the key', () => {
  const { S, sent, slept } = real({ MERAKI_KEY: 'mk', MERAKI_ORG_ID: '123' }, (url, req, n) => {
    if (url.includes('clients/search')) return [404, { errors: ['Not found'] }];
    if (n === 2) return [429, {}, { 'Retry-After': '2' }];
    if (n === 3) return [302, undefined, { Location: 'https://n1.meraki.com/api/v1/organizations/123/devices?macs%5B%5D=aa' }];
    return [200, [{ serial: 'Q2XX' }]];
  });
  assert.strictEqual(S.meraki().searchClient('02:F1:00:00:00:01'), null);
  assert.strictEqual(sent[0].url, 'https://api.meraki.com/api/v1/organizations/123/clients/search?mac=02%3Af1%3A00%3A00%3A00%3A01');
  assert.deepStrictEqual(plain(S.meraki().getDevicesByMac(['AA'])), [{ serial: 'Q2XX' }]);
  assert.deepStrictEqual(plain(slept), [2000]);
  assert.strictEqual(sent[3].url, 'https://n1.meraki.com/api/v1/organizations/123/devices?macs%5B%5D=aa');
  assert.strictEqual(sent[3].headers.Authorization, 'Bearer mk');
});

test('IIQ: the light list and the full record page by $p; getUser keeps only an exact email', () => {
  const { S, sent } = real({ IIQ_SITE: 'district', IIQ_SITE_ID: 'site', IIQ_TOKEN: 't' }, (url) => {
    if (url.includes('/users/list') || /\/users\?/.test(url)) return [200, { Items: [{ Email: 'a@nssk12.org' }], Paging: { PageCount: 3, PageIndex: 1 } }];
    if (url.includes('search/v2')) return [200, { Item: { Users: [{ Email: 'aa@nssk12.org', UserId: 'u0' }, { Email: 'A@nssk12.org', UserId: 'u1' }] } }];
    return [200, { Item: { UserId: 'u1', Email: 'A@nssk12.org', Grade: '7' } }];
  });
  const page = S.iiqUsers().listUsers({ pageToken: '1', maxResults: 1000 });
  assert.strictEqual(sent[0].url, 'https://district.incidentiq.com/api/v1.0/users/list?%24p=1&%24s=1000');
  assert.strictEqual(sent[0].method, 'POST');
  assert.deepStrictEqual(plain(sent[0].headers), { SiteId: 'site', Authorization: 'Bearer t', Client: 'ApiClient' });
  assert.strictEqual(page.nextPageToken, '2');
  S.iiqUsers().listUserRecords({ pageToken: '0', maxResults: 1000 });
  assert.strictEqual(sent[1].url, 'https://district.incidentiq.com/api/v1.0/users?%24p=0&%24s=1000');
  assert.strictEqual(S.iiqUsers().getUser('a@nssk12.org').Grade, '7');
  assert.match(sent[3].url, /\/users\/u1$/);
});

test('a refusal names the system and status; a thrown fetch is a timeout', () => {
  const { S } = real({}, () => [403, { error: { status: 'PERMISSION_DENIED' } }]);
  assert.throws(() => S.gadmin().listDevices({}), (e) => e.system === 'GAdmin' && e.status === 403 && e.reason === 'PERMISSION_DENIED');
  const t = real({}, () => { throw new Error('Timeout: https://x'); });
  assert.throws(() => t.S.gadmin().listUsers({}), (e) => e.status === 0);
});

test('Test connections: on the fakes every system answers; with no keys the real ones say which setting is empty', () => {
  const app = makeApp({});
  app.as('sdomenicali@nssk12.org');
  const ok = app.call('testConnections').value;
  assert.strictEqual(ok.mode, 'fake');
  assert.ok(ok.results.every((r) => r.ok), JSON.stringify(ok));
  const out = makeApp({ seed: false, props: { SERVICES: 'real' } });
  out.ctx.UrlFetchApp = { fetch: () => ({ getResponseCode: () => 200, getContentText: () => '{}', getHeaders: () => ({}) }) };
  out.ctx.ScriptApp.getOAuthToken = () => 'tok';
  const res = out.ctx.Views.testConnections().results;
  // Google answers {}: no device and no user, which is not "Answered".
  assert.strictEqual(res.map((x) => x.ok).join(), [false, false, false, false, false, false].join());
  assert.match(res[0].text, /shows the tool no Chromebook/);
  assert.match(res[1].text, /shows the tool no user/);
  assert.match(res[2].text, /PDQ is not set up: the PDQ_KEY setting is empty/);
  assert.match(res[5].text, /Dell is not set up: the DELL_CLIENT_ID setting is empty/);
});

const DELL = 'https://apigtwb2c.us.dell.com';
test('Dell: client-credentials token once, then asset-entitlements with the tags and the bearer token', () => {
  const { S, sent } = real({ DELL_CLIENT_ID: 'id1', DELL_CLIENT_SECRET: 'sec1' }, (url) => url.endsWith('/token')
    ? [200, { access_token: 'dtok', expires_in: 3600 }]
    : [200, [{ serviceTag: 'ABC1234', invalid: false, entitlements: [{ endDate: '2028-08-14T23:59:59Z' }] }]]);
  const dell = S.dell();
  const a = dell.getWarranties(['ABC1234', 'DEF5678']);
  dell.getWarranties(['GHI9012']);
  assert.strictEqual(plain(a)[0].serviceTag, 'ABC1234');
  assert.strictEqual(sent.length, 3, 'one token for two calls');
  assert.strictEqual(sent[0].method, 'post');
  assert.strictEqual(sent[0].url, DELL + '/auth/oauth/v2/token');
  assert.deepStrictEqual(plain(sent[0].body), { grant_type: 'client_credentials', client_id: 'id1', client_secret: 'sec1' });
  assert.strictEqual(sent[1].url, DELL + '/PROD/sbil/eapi/v5/asset-entitlements?servicetags=ABC1234%2CDEF5678');
  assert.strictEqual(sent[1].headers.Authorization, 'Bearer dtok');
});

test('Dell: a refused key names Dell; no key says which setting is empty', () => {
  const { S } = real({ DELL_CLIENT_ID: 'id1', DELL_CLIENT_SECRET: 'bad' }, () => [401, { error: 'invalid_client' }]);
  assert.throws(() => S.dell().getWarranties(['ABC1234']), /Dell.*the key was refused/);
  const none = real({}, () => [200, {}]);
  assert.throws(() => none.S.dell().getWarranties(['ABC1234']), /Dell is not set up: the DELL_CLIENT_ID setting is empty/);
  assert.strictEqual(none.sent.length, 0, 'nothing sent without a key');
});

test('Meraki: networks of the organization; a network\'s clients from the last 7 days, 5000 a page', () => {
  const { S, sent } = real({ MERAKI_KEY: 'k', MERAKI_ORG_ID: 'o 1' }, (url) => url.includes('/clients')
    ? [200, [{ mac: '00:1b:4f:00:01:02', ssid: 'Staff-WiFi', lastSeen: 1796665680 }]]
    : [200, [{ id: 'L_1', name: 'NPS' }]]);
  assert.deepStrictEqual(plain(S.meraki().listNetworks()), [{ id: 'L_1', name: 'NPS' }]);
  assert.strictEqual(S.meraki().listNetworkClients('L_1').length, 1);
  assert.match(sent[0].url, /\/organizations\/o%201\/networks\?perPage=1000$/);
  assert.match(sent[1].url, /\/networks\/L_1\/clients\?timespan=604800&perPage=5000$/);
  assert.strictEqual(sent[1].headers.Authorization, 'Bearer k');
});
