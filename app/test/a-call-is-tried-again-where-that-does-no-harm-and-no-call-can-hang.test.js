// Google documents 503 backendError while paging a long list, and says to retry a 5xx with backoff. The real layer sends a read again, twice, after
// a server error or no answer, and so a write that does no harm twice (a patch, a move); a Drive share is never sent again (it may have
// landed: the caller's "unknown" says so), and a deprovision only with the "already done" reading. Every request has a timeoutSeconds well under the
// 6-minute run, so a hung call reaches the "no answer" branches instead of killing the run.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const KEYS = { PDQ_KEY: 'k', MERAKI_KEY: 'k', MERAKI_ORG_ID: '1', IIQ_SITE: 'site', IIQ_SITE_ID: 's', IIQ_TOKEN: 't', DELL_CLIENT_ID: 'c', DELL_CLIENT_SECRET: 's' };
function real(answer) {
  const app = makeApp({ seed: false, props: Object.assign({ SERVICES: 'real' }, KEYS) });
  const sent = [], slept = [];
  const one = (url, req) => {
    sent.push({ url, req });
    const a = answer(url, req || {}, sent.length);
    if (a === 'throw') throw new Error('Timeout: ' + url);
    if (a === 'quota') throw new Error('Service invoked too many times for one day: urlfetch.');
    return { getResponseCode: () => a[0], getContentText: () => (a[1] === undefined ? '' : JSON.stringify(a[1])), getHeaders: () => ({}) };
  };
  app.ctx.UrlFetchApp = { fetch: one, fetchAll: (list) => list.map((r) => one(r.url, r)) };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  app.ctx.Utilities.sleep = (ms) => slept.push(ms);
  return { S: app.ctx.Services, sent, slept };
}

test('one 503 on a read is sent again; two 503s and then an answer is still an answer; three give up', () => {
  const ok = { chromeosdevices: [{ serialNumber: 'A' }] };
  const one = real((u, r, n) => (n === 1 ? [503, { error: { code: 503, errors: [{ reason: 'backendError' }] } }] : [200, ok]));
  assert.strictEqual(one.S.gadmin().listDevices({}).chromeosdevices.length, 1);
  assert.strictEqual(one.slept.length, 1);
  const two = real((u, r, n) => (n <= 2 ? [503, {}] : [200, ok]));
  assert.strictEqual(two.S.gadmin().listDevices({}).chromeosdevices.length, 1);
  const three = real(() => [503, { error: { errors: [{ reason: 'backendError' }] } }]);
  assert.throws(() => three.S.gadmin().listDevices({}), (e) => e.status === 503 && e.reason === 'backendError' && /could not answer/.test(e.message));
  assert.strictEqual(three.sent.length, 3, 'the first try and two more');
});

test('a read that got no answer is sent again; a used-up daily quota is not', () => {
  const r = real((u, q, n) => (n === 1 ? 'throw' : [200, { data: [] }]));
  assert.strictEqual(r.S.pdq().listDevices({}).data.length, 0);
  const q = real(() => 'quota');
  assert.throws(() => q.S.pdq().listDevices({}), (e) => e.status === 0 && e.reason === 'quota');
  assert.strictEqual(q.sent.length, 1);
});

test('IIQ\'s two list calls (POST, but only asking) are reads: a 502 is sent again', () => {
  const r = real((u, q, n) => (n === 1 ? [502, {}] : [200, { Items: [], Paging: { PageCount: 1 } }]));
  assert.strictEqual(r.S.iiqUsers().listUsers({}).users.length, 0);
});

test('Google writes that do no harm twice (patch, move) are sent again after a server error, twice, with Google\'s own reason kept; Drive writes are not', () => {
  const w = real(() => [503, { error: { errors: [{ reason: 'backendError' }] } }]);
  const out = w.S.gadmin().patchDevices([{ serial: '5CD1', deviceId: 'd1', fields: { notes: 'x' } }]);
  assert.deepStrictEqual([out[0].result, out[0].status, out[0].reason, w.sent.length], ['unknown', 503, 'backendError', 3]);
  const one = real((u, req, n) => (n === 1 ? [503, { error: { errors: [{ reason: 'backendError' }] } }] : [200, { notes: 'x' }]));
  one.S.gadmin().patchDevice('5CD1', { notes: 'x' }, 'd1');
  assert.strictEqual(one.sent.length, 2, 'a single change survives one 503');
  const m = real(() => [503, {}]);
  assert.strictEqual(m.S.gadmin().moveDevices(['5CD1'], '/X', { '5CD1': 'd1' })[0].result, 'unknown');
  assert.strictEqual(m.sent.length, 3);
  const d = real((u, req) => (req.method === 'POST' ? [503, {}] : [200, {}]));
  const shared = JSON.parse(JSON.stringify(d.S.drive().shareFile('f', ['a@x.org'])));
  assert.deepStrictEqual([shared.shared.length, shared.failed[0].status], [0, 503], 'listed as not shared, with the status');
  assert.strictEqual(d.sent.length, 1, 'a Drive share is not sent again');
});

test('a single change that meets a quota answer (403 userRateLimitExceeded) waits on Google\'s schedule and is not dropped', () => {
  const r = real((u, req, n) => (n <= 2 ? [403, { error: { code: 403, errors: [{ reason: 'userRateLimitExceeded' }], status: 'PERMISSION_DENIED' } }] : [200, { notes: 'x' }]));
  r.S.gadmin().patchDevice('5CD1', { notes: 'x' }, 'd1');
  assert.deepStrictEqual([r.sent.length, r.slept.length], [3, 2]);
  const q = real(() => [403, { error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } }]);
  assert.throws(() => q.S.gadmin().patchDevice('5CD1', { notes: 'x' }, 'd1'), (e) => e.status === 403 && e.reason === 'quotaExceeded');
  assert.strictEqual(q.sent.length, 6, 'the first try and five more, 1, 2, 4, 8 and 16 seconds on');
});

test('a chunk of patches that all meet a 503 is one failed call: the answers share a tag; one device that fails alone has none', () => {
  const r = real(() => [503, { error: { errors: [{ reason: 'backendError' }] } }]);
  const out = r.S.gadmin().patchDevices([1, 2, 3].map((n) => ({ serial: '5CD' + n, deviceId: 'd' + n, fields: { notes: 'x' } })));
  assert.deepStrictEqual(Array.from(new Set(out.map((x) => x.result))), ['unknown']);
  assert.strictEqual(new Set(out.map((x) => x.call)).size, 1);
  assert.ok(out[0].call, 'a tag');
  assert.ok(out.every((x) => x.reason === 'backendError' && x.status === 503));
  const one = real((u) => (/d2$/.test(u) ? [503, {}] : [200, {}]));
  const out1 = one.S.gadmin().patchDevices([1, 2, 3].map((n) => ({ serial: '5CD' + n, deviceId: 'd' + n, fields: { notes: 'x' } })));
  assert.strictEqual(out1[1].call, undefined);
});

test('a chunk that gets no answer is tried again and, still silent, is "unknown" for all of it, tagged, with the reason timeout', () => {
  const t = real(() => 'throw');
  const out = t.S.gadmin().patchDevices([1, 2].map((n) => ({ serial: '5CD' + n, deviceId: 'd' + n, fields: { notes: 'x' } })));
  assert.deepStrictEqual([out[0].result, out[0].reason, out[0].call === out[1].call && !!out[0].call], ['unknown', 'timeout', true]);
  assert.strictEqual(t.sent.length, 3, 'three fetchAll tries (the recorder stops at the first request of each)');
  const q = real(() => 'quota');
  assert.strictEqual(q.S.gadmin().patchDevices([{ serial: '5CD1', deviceId: 'd1', fields: { notes: 'x' } }])[0].reason, 'quota');
  assert.strictEqual(q.sent.length, 1);
});

test('a deprovision that met a 503 and was sent again: Google\'s "already deprovisioned" to the second try is done; without a retry it is a refusal', () => {
  let n = 0;
  const r = real(() => (++n === 1 ? [503, {}] : [200, { changeChromeOsDeviceStatusResults: [{ deviceId: 'd1', error: { code: 9, message: 'Illegal device state transition' } }] }]));
  assert.strictEqual(r.S.gadmin().deprovisionDevices([{ serial: '5CD1', deviceId: 'd1' }], 'retiring_device')[0].result, 'done');
  const plainRefusal = real(() => [200, { changeChromeOsDeviceStatusResults: [{ deviceId: 'd1', error: { code: 9, message: 'Illegal device state transition' } }] }]);
  assert.strictEqual(plainRefusal.S.gadmin().deprovisionDevices([{ serial: '5CD1', deviceId: 'd1' }], 'retiring_device')[0].result, 'refused');
});

test('every request of every real layer sets a timeoutSeconds under two minutes', () => {
  const r = real((u) => (/token$/.test(u) ? [200, { access_token: 'x' }] : /drive|sheets/.test(u) ? [200, { id: 'a', mimeType: 'application/vnd.google-apps.spreadsheet', sheets: [{ properties: { title: 'T', index: 0 } }] }]
    : /apigtwb2c/.test(u) ? [200, [{ serviceTag: 'ABC1234', entitlements: [] }]] : /incidentiq/.test(u) ? [200, { Items: [] }] : [200, {}]));
  const S = r.S;
  S.gadmin().listDevices({}); S.gadmin().patchDevices([{ serial: '5CD1', deviceId: 'd', fields: { notes: 'x' } }]); S.pdq().listDevices({}); S.meraki().searchClient('02:00:00:00:00:01');
  S.iiqUsers().listUsers({}); S.dell().getWarranties(['ABC1234']); S.drive().readTable('a');
  const bad = r.sent.filter((x) => !(x.req.timeoutSeconds > 0 && x.req.timeoutSeconds <= 120)).map((x) => x.url.split('/')[2]);
  assert.strictEqual(bad.length, 0, bad.length + ' of ' + r.sent.length + ' requests set none: ' + Array.from(new Set(bad)).join(', '));
});
