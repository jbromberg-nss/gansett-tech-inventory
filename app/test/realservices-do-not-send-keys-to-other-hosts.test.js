// A redirect never carries an API key or the tool account's token to another host (review 2, m4), and the conversion copy of an
// imported Excel file is closed to link and domain sharing while it lives (review 2, M3). The real layers, against a recording
// UrlFetchApp; no network.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

function real(props, answer) {
  const app = makeApp({ seed: false, props: Object.assign({ SERVICES: 'real' }, props) });
  const sent = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => {
    sent.push({ url, method: req.method, headers: req.headers });
    const [code, body, headers] = answer(url, req, sent.length);
    return { getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)), getHeaders: () => headers || {} };
  } };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  return { S: app.ctx.Services, sent };
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const redirectTo = (loc) => (url, req, n) => (n === 1 ? [302, undefined, { Location: loc }] : [200, { chromeosdevices: [] }]);

test('a redirect to another host is not followed: Google Admin\'s token and the PDQ key go nowhere else', () => {
  ['https://evil.example/steal', 'https://admin.googleapis.com.evil.example/x', 'http://admin.googleapis.com/x', 'https://evil.example@admin.googleapis.com/x', '//evil.example/x'].forEach((loc) => {
    const g = real({}, redirectTo(loc));
    assert.throws(() => g.S.gadmin().listDevices({}), (e) => e.status === 302 && e.reason === 'redirect' && /not followed/.test(e.message), loc);
    assert.strictEqual(g.sent.length, 1, 'no second request to ' + loc);
  });
  const p = real({ PDQ_KEY: 'k' }, redirectTo('https://n1.meraki.com/x'));
  assert.throws(() => p.S.pdq().listDevices({}), (e) => e.reason === 'redirect', 'another vendor\'s host is not Meraki\'s shard');
  assert.strictEqual(p.sent.length, 1);
});

test('a redirect to the same host is followed with the same headers, an absolute path included', () => {
  const g = real({}, redirectTo('/admin/directory/v1/elsewhere'));
  g.S.gadmin().listDevices({});
  assert.strictEqual(g.sent.length, 2);
  assert.strictEqual(g.sent[1].url, 'https://admin.googleapis.com/admin/directory/v1/elsewhere');
  assert.strictEqual(g.sent[1].headers.Authorization, 'Bearer tok');
});

test('Meraki may redirect to its own shards (https, *.meraki.com) and nowhere else', () => {
  const ok = real({ MERAKI_KEY: 'mk', MERAKI_ORG_ID: '1' }, redirectTo('https://n42.meraki.com/api/v1/organizations/1/devices'));
  ok.S.meraki().getDevicesByMac(['aa']);
  assert.strictEqual(ok.sent[1].url, 'https://n42.meraki.com/api/v1/organizations/1/devices');
  assert.strictEqual(ok.sent[1].headers.Authorization, 'Bearer mk');
  ['https://evil.example/x', 'http://n42.meraki.com/x', 'https://meraki.com.evil.example/x', 'https://evil.example@n42.meraki.com/x', 'https://n42.meraki.com\\@evil.example/x'].forEach((loc) => {
    const bad = real({ MERAKI_KEY: 'mk', MERAKI_ORG_ID: '1' }, redirectTo(loc));
    assert.throws(() => bad.S.meraki().getDevicesByMac(['aa']), (e) => e.reason === 'redirect', loc);
    assert.strictEqual(bad.sent.length, 1, loc);
  });
});

test('an Excel import\'s conversion copy is made with the domain\'s default sharing ignored, so nothing needs closing afterwards', () => {
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const { S, sent } = real({}, (url, req) => {
    if (req.method === 'POST' && /\/copy\?/.test(url)) return [200, { id: 'copy-1' }];
    if (req.method === 'PATCH') return [200, {}];
    if (/\/drive\/v3\/files\/X1\?/.test(url)) return [200, { id: 'X1', name: 'list.xlsx', mimeType: XLSX, trashed: false }];
    if (/\/values\//.test(url)) return [200, { values: [['Serial'], ['5CD2']] }];
    if (/spreadsheets\/copy-1\?/.test(url)) return [200, { sheets: [{ properties: { title: 'Devices', index: 0 } }] }];
    return [500, {}];
  });
  assert.strictEqual(S.drive().readTable('X1').kind, 'xlsx');
  const copy = sent.find((r) => r.method === 'POST');
  assert.match(copy.url, /[?&]ignoreDefaultVisibility=true(&|$)/);
  assert.ok(!sent.some((r) => /permissions/.test(r.url) || r.method === 'DELETE'), 'no permission is listed or deleted');
});
