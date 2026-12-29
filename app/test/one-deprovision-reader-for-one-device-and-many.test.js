// batchChangeStatus answers 200 with one result for each device: { deviceId, error: google.rpc.Status } or { deviceId, response }. The one-device
// path (Delete's direct write) is one item of the same call, read by the same code as the many-device path (the drain).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

function real(body, code) {
  const app = makeApp({ seed: false, props: { SERVICES: 'real' } });
  const sent = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => { sent.push(url); return { getResponseCode: () => code || 200, getContentText: () => JSON.stringify(body), getHeaders: () => ({}) }; } };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  app.ctx.Utilities.sleep = () => {};
  return { app, S: app.ctx.Services, sent };
}
const both = (body, code) => {
  const r = real(body, code);
  const one = r.app.ctx.Actions.call(() => r.S.gadmin().deprovisionDevice('5CD1', 'retiring_device', 'd1'));
  const many = r.S.gadmin().deprovisionDevices([{ serial: '5CD1', deviceId: 'd1' }], 'retiring_device')[0].result;
  return { one, many };
};
const err = (code, status) => ({ changeChromeOsDeviceStatusResults: [{ deviceId: 'd1', error: Object.assign({ code, message: 'm' }, status ? { status } : {}) }] });

test('an answer with no result for the device is "unknown" for one device and for many, never "done"', () => {
  assert.deepStrictEqual(both({}), { one: 'unknown', many: 'unknown' });
  assert.deepStrictEqual(both({ changeChromeOsDeviceStatusResults: [{ deviceId: 'other' }] }), { one: 'unknown', many: 'unknown' });
});

test('a result with no error is "done" for one device and for many', () => {
  assert.deepStrictEqual(both({ changeChromeOsDeviceStatusResults: [{ deviceId: 'd1', response: {} }] }), { one: 'done', many: 'done' });
});

test('google.rpc codes: 3, 5, 7 and 9 are refusals; 1, 2, 4, 8, 10, 13, 14 and 15 and any 5xx are "unknown"; HTTP-style 400 stays a refusal', () => {
  [3, 5, 7, 9, 400, 404].forEach((c) => assert.deepStrictEqual(both(err(c)), { one: 'refused', many: 'refused' }, 'code ' + c));
  [1, 2, 4, 8, 10, 13, 14, 15, 503].forEach((c) => assert.deepStrictEqual(both(err(c)), { one: 'unknown', many: 'unknown' }, 'code ' + c));
  assert.deepStrictEqual(both(err(undefined, 'UNAVAILABLE')), { one: 'unknown', many: 'unknown' });
});

test('a whole call refused with 403 is a refusal; one answered 503 is "unknown"', () => {
  assert.deepStrictEqual(both({ error: { code: 403, errors: [{ reason: 'forbidden' }] } }, 403), { one: 'refused', many: 'refused' });
  assert.deepStrictEqual(both({ error: { code: 503 } }, 503), { one: 'unknown', many: 'unknown' });
});

test('one device is one batch call: the same URL, one device ID', () => {
  const r = real({ changeChromeOsDeviceStatusResults: [{ deviceId: 'd1' }] });
  const d = r.S.gadmin().deprovisionDevice('5CD1', 'retiring_device', 'd1');
  assert.strictEqual(d.status, 'DEPROVISIONED');
  assert.deepStrictEqual(r.sent.map((u) => u.split('chromeos')[1]), [':batchChangeStatus']);
});

test('many devices: each answer sits at its own item\'s place, whatever failed to be found first', () => {
  const app = makeApp({ seed: false, props: { SERVICES: 'real' } });
  app.ctx.UrlFetchApp = { fetch: (url) => url.includes('query=') ? { getResponseCode: () => 200, getContentText: () => JSON.stringify({ chromeosdevices: [] }), getHeaders: () => ({}) }
    : { getResponseCode: () => 200, getContentText: () => JSON.stringify({ changeChromeOsDeviceStatusResults: [{ deviceId: 'd2' }] }), getHeaders: () => ({}) } };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  const out = app.ctx.Services.gadmin().deprovisionDevices([{ serial: '5CD1' }, { serial: '5CD2', deviceId: 'd2' }], 'retiring_device');
  assert.strictEqual(JSON.stringify(out.map((x) => [x.serial, x.result])), JSON.stringify([['5CD1', 'refused'], ['5CD2', 'done']]));
});
