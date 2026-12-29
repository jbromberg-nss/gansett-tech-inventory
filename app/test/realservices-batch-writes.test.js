// The real Google Admin layer's batch writes (T75), against a recording UrlFetchApp with fetchAll: patches go out in chunks through
// fetchAll with the device IDs the caller already has; a rate limit is waited out on Google's own schedule (1, 2, 4, 8, 16 seconds
// plus up to a second at random) with a smaller chunk; moves and deprovisions go 50 a call; the one email the tool sends goes through
// MailApp. No network. The global HTTP batch endpoint is not used (it is not verified for ChromeOS).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

function real(props, answer) {
  const app = makeApp({ seed: false, props: Object.assign({ SERVICES: 'real' }, props) });
  const sent = [], slept = [], chunks = [];
  const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)), getHeaders: () => ({}) });
  const record = (url, req) => {
    sent.push({ url, method: req.method, body: req.payload ? JSON.parse(req.payload) : undefined });
    const [code, body] = answer(url, req, sent.length);
    return reply(code, body);
  };
  app.ctx.UrlFetchApp = {
    fetch: (url, req) => record(url, req),
    fetchAll: (reqs) => { chunks.push(reqs.length); return reqs.map((r) => record(r.url, r)); }
  };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  app.ctx.Utilities.sleep = (ms) => slept.push(ms);
  return { app, S: app.ctx.Services, sent, slept, chunks };
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const D = 'https://admin.googleapis.com/admin/directory/v1/customer/my_customer/devices/chromeos';
const items = (n, fields) => Array.from({ length: n }, (_, i) => ({ serial: '5CD' + String(i).padStart(3, '0'), deviceId: 'id' + i, fields: fields || { notes: 'x' } }));

test('GAdmin: patchDevices sends 20 patches to a fetchAll chunk by the caller\'s device IDs, with no search first, one answer per device', () => {
  const { S, sent, chunks } = real({}, (url, req) => url.endsWith('/id7') ? [400, { error: { status: 'INVALID_ARGUMENT' } }] : url.endsWith('/id9') ? [503, {}] : [200, {}]);
  const out = S.gadmin().patchDevices(items(45, { notes: 'x', annotatedUser: 'A', orgUnitPath: '/ignored' }));
  assert.deepStrictEqual(chunks, [20, 20, 5, 1, 1], 'the device Google answered 503 is sent again, twice (the same values written again do no harm)');
  assert.ok(sent.every((r) => r.method === 'PATCH'), 'only patches: no search');
  assert.strictEqual(sent[0].url, D + '/id0');
  assert.deepStrictEqual(plain(sent[0].body), { annotatedUser: 'A', notes: 'x' }, 'only the four fields');
  assert.strictEqual(out.length, 45);
  assert.deepStrictEqual(plain(out[0]), { serial: '5CD000', result: 'done' });
  assert.strictEqual(out[7].result, 'refused');
  assert.strictEqual(out[9].result, 'unknown');
  assert.strictEqual(out.filter((r) => r.result === 'done').length, 43);
  assert.ok(!out[9].call, 'one device alone is no failed call');
});

test('GAdmin: a request group answered 503 is tried again after the backoff; one blip does not fail it', () => {
  let n = 0;
  const { S, slept } = real({}, () => (++n <= 20 ? [503, { error: { status: 'UNAVAILABLE' } }] : [200, {}]));
  const out = S.gadmin().patchDevices(items(20));
  assert.ok(out.every((r) => r.result === 'done'), JSON.stringify(out[0]));
  assert.strictEqual(slept.length, 1);
});

test('GAdmin: a group that keeps answering 503 is unknown for every device, tagged as one failed call, after three tries', () => {
  const { S, chunks } = real({}, () => [503, {}]);
  const out = S.gadmin().patchDevices(items(20));
  assert.strictEqual(chunks.length > 2, true);
  assert.ok(out.every((r) => r.result === 'unknown' && r.status === 503 && r.call), JSON.stringify(out[0]));
  assert.strictEqual(new Set(out.map((r) => r.call)).size, 1, 'one tag for the one failed call');
});

test('GAdmin: a single patch and a single deprovision wait out a quota answer and a server error like the batch calls do', () => {
  let n = 0;
  const { S, slept } = real({}, () => (++n === 1 ? [403, { error: { errors: [{ reason: 'quotaExceeded' }] } }] : n === 2 ? [503, {}] : [200, { changeChromeOsDeviceStatusResults: [{ deviceId: 'a' }] }]));
  S.gadmin().patchDevice('5CD1', { notes: 'x' }, 'a');
  assert.strictEqual(slept.length, 2);
  n = 0;
  S.gadmin().deprovisionDevice('5CD1', 'retiring_device', 'a');
  assert.ok(n >= 3);
});

test('GAdmin: the chunk size is a script property; a device with no ID is searched for', () => {
  const { S, sent, chunks } = real({ GADMIN_PATCH_CHUNK: '10' }, (url, req) => req.method === 'GET'
    ? [200, { chromeosdevices: [{ serialNumber: '5CD999', deviceId: 'found' }] }] : [200, {}]);
  S.gadmin().patchDevices(items(25).concat([{ serial: '5CD999', fields: { notes: 'y' } }]));
  assert.deepStrictEqual(chunks, [10, 10, 6]);
  assert.strictEqual(sent.filter((r) => r.method === 'GET').length, 1);
  assert.ok(sent.some((r) => r.method === 'PATCH' && r.url.indexOf('/found') > 0));
});

test('GAdmin: a patch answered 429 waits on Google\'s schedule and is sent again in a smaller chunk; the others are not repeated', () => {
  let limited = 0;
  const { S, sent, slept, chunks } = real({}, (url) => {
    if (url.endsWith('/id3') && limited < 2) { limited++; return [429, { error: { status: 'RESOURCE_EXHAUSTED' } }]; }
    return [200, {}];
  });
  const out = S.gadmin().patchDevices(items(8));
  assert.ok(out.every((r) => r.result === 'done'));
  assert.deepStrictEqual(chunks, [8, 1, 1]);
  assert.strictEqual(sent.filter((r) => r.url.endsWith('/id0')).length, 1, 'a device that went through is not sent again');
  assert.strictEqual(sent.filter((r) => r.url.endsWith('/id3')).length, 3);
  assert.strictEqual(slept.length, 2);
  assert.ok(slept[0] >= 1000 && slept[0] < 2000, 'about 1 s: ' + slept[0]);
  assert.ok(slept[1] >= 2000 && slept[1] < 3000, 'about 2 s: ' + slept[1]);
});

test('GAdmin: a 403 userRateLimitExceeded is a rate limit too: five waits (1, 2, 4, 8, 16 s), then Google\'s own answer stands', () => {
  const { S, slept } = real({}, (url) => url.endsWith('/id0') ? [403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } }] : [200, {}]);
  const out = S.gadmin().patchDevices(items(2));
  assert.strictEqual(out[1].result, 'done');
  assert.strictEqual(out[0].result, 'refused', 'after the waits, Google\'s own 403 stands');
  assert.deepStrictEqual(slept.map((ms) => Math.floor(ms / 1000)), [1, 2, 4, 8, 16]);
  assert.ok(slept.every((ms) => ms % 1000 < 1000));
});

test('GAdmin: a chunk that throws (a timeout) is unknown for all of it', () => {
  const { S, app } = real({}, () => [200, {}]);
  app.ctx.UrlFetchApp.fetchAll = () => { throw new Error('Timeout'); };
  const out = S.gadmin().patchDevices(items(3));
  assert.deepStrictEqual(plain(out.map((r) => r.result)), ['unknown', 'unknown', 'unknown']);
});

test('GAdmin: deprovisionDevices is one batchChangeStatus call for each 50 devices, each device\'s own answer', () => {
  const { S, sent } = real({}, (url, req) => {
    const ids = JSON.parse(req.payload).deviceIds;
    return [200, { changeChromeOsDeviceStatusResults: ids.filter((id) => id !== 'id56').map((id) => id === 'id5' ? { deviceId: id, error: { code: 400, message: 'already' } } : id === 'id55' ? { deviceId: id, error: { code: 14, message: 'unavailable' } } : { deviceId: id }) }];
  });
  const out = S.gadmin().deprovisionDevices(items(60), 'retiring_device');
  const posts = sent.filter((r) => r.method === 'POST');
  assert.strictEqual(posts.length, 2, '60 devices, 50 to a call');
  assert.strictEqual(posts[0].url, D + ':batchChangeStatus');
  assert.strictEqual(posts[0].body.deviceIds.length, 50);
  assert.strictEqual(posts[0].body.deprovisionReason, 'DEPROVISION_REASON_RETIRING_DEVICE');
  assert.strictEqual(out.length, 60);
  assert.strictEqual(out[0].result, 'done');
  assert.strictEqual(out[5].result, 'refused');
  assert.strictEqual(out[55].result, 'unknown');
  assert.strictEqual(out[56].result, 'unknown', 'no answer for the device is unknown');
});

test('GAdmin: a deprovision call that fails as a whole is refused for a 4xx and unknown for a 5xx', () => {
  const four = real({}, () => [403, { error: { status: 'PERMISSION_DENIED' } }]).S.gadmin().deprovisionDevices(items(2), 'retiring_device');
  assert.deepStrictEqual(plain(four.map((r) => r.result)), ['refused', 'refused']);
  const five = real({}, () => [503, {}]).S.gadmin().deprovisionDevices(items(2), 'retiring_device');
  assert.deepStrictEqual(plain(five.map((r) => r.result)), ['unknown', 'unknown']);
});

test('Mail: the one email the tool sends goes through MailApp, to the addresses given, and the interfaces agree', () => {
  const { S, app } = real({}, () => [200, {}]);
  const mails = [];
  app.ctx.MailApp = { sendEmail: (m) => mails.push(m) };
  assert.strictEqual(S.mail().send({ to: ['a@nssk12.org', 'b@nssk12.org'], subject: 'S', body: 'B' }), true);
  assert.deepStrictEqual(plain(mails), [{ to: 'a@nssk12.org,b@nssk12.org', subject: 'S', body: 'B' }]);
  assert.deepStrictEqual(plain(S.INTERFACES.mail), ['send']);
});

// --- reads before the writes (the queue works from what Google Admin holds now) ---------------------------------------------------

const dev = (id) => ({ deviceId: id, serialNumber: '5CD' + id.slice(2).padStart(3, '0'), status: 'ACTIVE', notes: 'n' + id });

test('GAdmin: getDevices reads 20 devices to a fetchAll chunk by the caller\'s IDs; a 404 is searched for by serial, a device with no ID is searched for', () => {
  const { S, sent, chunks } = real({}, (url, req) => {
    if (url.indexOf('/devices/chromeos/id') >= 0 && url.indexOf('?') >= 0) {
      const id = /chromeos\/(id\d+)/.exec(url)[1];
      return id === 'id3' ? [404, { error: { status: 'NOT_FOUND' } }] : [200, dev(id)];
    }
    return [200, { chromeosdevices: [{ serialNumber: '5CD003', deviceId: 'newid3' }, { serialNumber: '5CD777', deviceId: 'x777' }] }];
  });
  const list = items(25).map((it) => ({ serial: it.serial, deviceId: it.deviceId })).concat([{ serial: '5CD777' }]);
  const out = S.gadmin().getDevices(list);
  assert.deepStrictEqual(chunks, [20, 5], 'reads go out in chunks of 20 with no search first');
  assert.ok(sent.slice(0, 25).every((r) => r.method === 'GET'));
  assert.strictEqual(out.length, 26);
  assert.strictEqual(out[0].result, 'done');
  assert.strictEqual(out[0].device.notes, 'nid0');
  assert.strictEqual(out[3].device.deviceId, 'newid3', 'the copy\'s ID is gone: found by its serial');
  assert.strictEqual(out[25].device.deviceId, 'x777', 'no ID given: searched for');
});

test('GAdmin: getDevices says null for a device Google Admin does not have, tries a server error again, and tags devices of one failed call', () => {
  const { S } = real({}, (url) => (url.indexOf('/devices/chromeos?') >= 0 ? [200, { chromeosdevices: [] }] : url.endsWith('id1?projection=FULL') ? [404, {}] : [503, {}]));
  const out = S.gadmin().getDevices([{ serial: '5CD000', deviceId: 'id0' }, { serial: '5CD001', deviceId: 'id1' }, { serial: '5CD002', deviceId: 'id2' }]);
  assert.strictEqual(out[1].result, 'done');
  assert.strictEqual(out[1].device, null);
  assert.ok(out[0].result === 'unknown' && out[0].status === 503 && out[0].call && out[0].call === out[2].call, JSON.stringify(out));
});

test('GAdmin: getDevices waits out a rate limit with a smaller chunk and answers unknown for a 403 that is no rate limit', () => {
  let n = 0;
  const { S, slept } = real({}, (url) => (url.endsWith('id0?projection=FULL') ? (++n === 1 ? [429, {}] : [200, dev('id0')]) : [403, { error: { status: 'PERMISSION_DENIED' } }]));
  const out = S.gadmin().getDevices([{ serial: '5CD000', deviceId: 'id0' }, { serial: '5CD001', deviceId: 'id1' }]);
  assert.strictEqual(slept.length, 1);
  assert.strictEqual(out[0].result, 'done');
  assert.ok(out[1].result === 'unknown' && out[1].status === 403, JSON.stringify(out[1]));
});
