// admin.googleapis.com answers an error with errors[0].reason (the documented words: userRateLimitExceeded, quotaExceeded, notFound,
// accessNotConfigured), often details[].reason, and error.status (a google.rpc word such as PERMISSION_DENIED, which says less). The real layer
// reads them in that order, so a 403 rate limit is waited out and an API that is not turned on is named as that.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

function real(answer) {
  const app = makeApp({ seed: false, props: { SERVICES: 'real' } });
  const sent = [], slept = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => {
    sent.push({ url, method: req.method });
    const [code, body] = answer(url, req, sent.length);
    return { getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)), getHeaders: () => ({}) };
  }, fetchAll: (list) => list.map((r) => {
    sent.push({ url: r.url, method: r.method });
    const [code, body] = answer(r.url, r, sent.length);
    return { getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)), getHeaders: () => ({}) };
  }) };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  app.ctx.Utilities.sleep = (ms) => slept.push(ms);
  return { S: app.ctx.Services, sent, slept };
}
const body = (code, reason, status, extra) => ({ error: Object.assign({ code, message: 'm', errors: reason ? [{ message: 'm', domain: 'usageLimits', reason }] : undefined, status }, extra) });

for (const status of ['RESOURCE_EXHAUSTED', 'PERMISSION_DENIED']) {
  test('a 403 userRateLimitExceeded that also says ' + status + ' is waited out and sent again', () => {
    const r = real((url, req, n) => (n === 1 ? [403, body(403, 'userRateLimitExceeded', status)] : [200, {}]));
    const out = r.S.gadmin().patchDevices([{ serial: '5CD1', deviceId: 'd1', fields: { notes: 'x' } }]);
    assert.strictEqual(out[0].result, 'done');
    assert.strictEqual(r.slept.length, 1, 'one wait before the second try');
  });
}

test('a 403 quotaExceeded is a rate limit too; a plain 403 forbidden is a refusal and is not sent again', () => {
  const q = real((url, req, n) => (n === 1 ? [403, body(403, 'quotaExceeded', 'PERMISSION_DENIED')] : [200, {}]));
  assert.strictEqual(q.S.gadmin().patchDevices([{ serial: '5CD1', deviceId: 'd1', fields: { notes: 'x' } }])[0].result, 'done');
  const f = real(() => [403, body(403, 'forbidden', 'PERMISSION_DENIED')]);
  const out = f.S.gadmin().patchDevices([{ serial: '5CD1', deviceId: 'd1', fields: { notes: 'x' } }])[0];
  assert.deepStrictEqual([out.result, out.reason, f.sent.length], ['refused', 'forbidden', 1]);
});

test('a reason that is only in details[] (an ErrorInfo) is read; the status word is the last resort', () => {
  const d = real(() => [403, { error: { code: 403, message: 'm', status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }]);
  assert.throws(() => d.S.gadmin().listDevices({}), (e) => e.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT');
  const s = real(() => [404, { error: { code: 404, message: 'm', status: 'NOT_FOUND' } }]);
  assert.throws(() => s.S.gadmin().listDevices({}), (e) => e.reason === 'NOT_FOUND' && e.status === 404);
});

test('a move answered 404 says notFound and 404, so the queue looks the device up again', () => {
  const r = real(() => [404, body(404, 'notFound', 'NOT_FOUND')]);
  const a = r.S.gadmin().moveDevices(['5CD1'], '/X', { '5CD1': 'old' })[0];
  assert.deepStrictEqual([a.result, a.reason, a.status], ['refused', 'notFound', 404]);
});

test('an API that is not turned on is named as that, with what to do about it', () => {
  const r = real(() => [403, body(403, 'accessNotConfigured', 'PERMISSION_DENIED')]);
  assert.throws(() => r.S.gadmin().listDevices({}), (e) => e.status === 403 && e.reason === 'accessNotConfigured' && /accessNotConfigured/.test(e.message) && /not turned on for this script/.test(e.message) && /SETUP\.md/.test(e.message));
  const s = real(() => [403, body(403, 'insufficientPermissions', 'PERMISSION_DENIED')]);
  assert.throws(() => s.S.gadmin().listUsers({}), (e) => /lacks a permission/.test(e.message));
});

test('a 200 that is not JSON (a sign-in page) names the system and the answer, not a bare SyntaxError', () => {
  const app = makeApp({ seed: false, props: { SERVICES: 'real', PDQ_KEY: 'k' } });
  app.ctx.UrlFetchApp = { fetch: () => ({ getResponseCode: () => 200, getContentText: () => '<html>Sign in</html>', getHeaders: () => ({}) }) };
  assert.throws(() => app.ctx.Services.pdq().listDevices({}), (e) => e.system === 'PDQ' && e.reason === 'notJson' && e.status === 200 && !/Sign in/.test(e.message));
});
