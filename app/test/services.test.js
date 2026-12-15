// One interface per outside system; real or fake chosen by the SERVICES setting.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

test('fake is the default; only SERVICES=real picks the real layer', () => {
  for (const [value, mode] of [[undefined, 'fake'], ['fake', 'fake'], ['Real', 'fake'], ['real', 'real']]) {
    const app = makeApp({ seed: false, props: { SERVICES: value } });
    if (value === undefined) delete app.gas.state.props.SERVICES;
    assert.strictEqual(app.ctx.Settings.servicesMode(), mode, String(value));
  }
});

test('real and fake implement the same interface for every system', () => {
  const app = makeApp({ seed: false });
  const S = app.ctx.Services;
  for (const [system, methods] of Object.entries(S.INTERFACES)) {
    const real = app.ctx.RealServices[system]();
    const fake = app.ctx.FakeServices[system]();
    assert.deepStrictEqual(Object.keys(real).sort(), [...methods].sort(), 'real ' + system);
    assert.deepStrictEqual(Object.keys(fake).sort(), [...methods].sort(), 'fake ' + system);
  }
});

test('the real layers refuse FX test serials before anything else', () => {
  const app = makeApp({ seed: false, props: { SERVICES: 'real' } });
  const S = app.ctx.Services;
  assert.throws(() => S.gadmin().getDevice('FXVM0SD'), /GAdmin \(real\) refuses test serial FXVM0SD/);
  assert.throws(() => S.gadmin().patchDevice(' fxvm0sd', { notes: 'x' }), /refuses test serial FXVM0SD/);
  assert.throws(() => S.gadmin().moveDevices(['5CD0001', 'FXVM0SD'], '/NPS'), /refuses test serial FXVM0SD/);
  assert.throws(() => S.pdq().getDevice('FXAQMQL'), /PDQ \(real\) refuses test serial/);
  assert.throws(() => S.gadmin().deprovisionDevice('FXVM0SD', 'retiring_device'), /refuses test serial FXVM0SD/);
  assert.throws(() => S.meraki().searchClient('02:f1:00:00:00:01'), /Meraki is not set up: the MERAKI_(KEY|ORG_ID) setting is empty/);
  assert.throws(() => S.iiqUsers().listUsers({}), /IIQ users is not set up/);
});

test('fake GAdmin keeps state: a patch shows on the next read', () => {
  const app = makeApp({ seed: false });
  const g = app.ctx.Services.gadmin();
  g.patchDevice('FXVM0SD', { annotatedAssetId: '007' });
  assert.strictEqual(app.ctx.Services.gadmin().getDevice('fxvm0sd').annotatedAssetId, '007');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(g.moveDevices(['FXVM0SD', 'FXNOPE'], '/NPS/Students/2033'))),
    [{ serial: 'FXVM0SD', result: 'done' }, { serial: 'FXNOPE', result: 'refused', reason: 'notFound' }]);
  assert.strictEqual(g.getDevice('FXVM0SD').orgUnitPath, '/NPS/Students/2033');
});

test('fake GAdmin enforces field limits and pages', () => {
  const app = makeApp({ seed: false });
  const g = app.ctx.Services.gadmin();
  assert.throws(() => g.patchDevice('FXVM0SD', { annotatedUser: 'x'.repeat(101) }), /longer than 100/);
  const p1 = g.listDevices({ maxResults: 200 });
  assert.strictEqual(p1.chromeosdevices.length, 200);
  const p2 = g.listDevices({ maxResults: 200, pageToken: p1.nextPageToken });
  const p3 = g.listDevices({ maxResults: 200, pageToken: p2.nextPageToken });
  assert.strictEqual(p3.nextPageToken, undefined);
});

test('fake PDQ, Meraki and IIQ users answer from the fixtures', () => {
  const app = makeApp({ seed: false });
  const S = app.ctx.Services;
  assert.strictEqual(S.pdq().getDevice('FXAQMQL').name, 'NHS3450-TWOLFF');
  assert.strictEqual(S.meraki().searchClient('02:F1:0D:DD:0E:FD').mac, '02:f1:0d:dd:0e:fd');
  assert.strictEqual(S.meraki().searchClient('02:f1:00:00:00:00'), null);
  assert.strictEqual(S.iiqUsers().getUser('twolff@nssk12.org').SchoolIdNumber, '9065');
});

test('a failing live read is logged identity-free and the lookup still answers', () => {
  const app = makeApp({ as: 'astella@nssk12.org' });
  app.ctx.Services._made['fake:gadmin'] = { getDevice() { throw new Error('GAdmin 403 for astella@nssk12.org, user 999123'); } };
  const r = app.call('lookup', 'FXVM0SD').value;
  assert.strictEqual(r.devices[0].live.system, 'error');
  assert.match(app.rows('Debug_Log').pop().message, /live read failed for FXVM0SD: GAdmin 403 for \[email\], user \[number\]/);
});
