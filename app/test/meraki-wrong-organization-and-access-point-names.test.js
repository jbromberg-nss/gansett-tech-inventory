// Meraki answers 404 for a wrong organization ID or a key with no access, the same as for a MAC it never saw. So every Meraki copy and Test
// connections first ask for the organization's networks, and a wrong organization fails them in words. And Meraki's documented clients/search answer
// has the access point's MAC and not its name: the name is one more lookup (40 MACs a call, kept for hours).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const KEYS = { MERAKI_KEY: 'k', MERAKI_ORG_ID: 'o1' };

function copied(documented) {
  const app = makeApp({ as: ADMIN });
  if (documented) app.ctx.FakeControl.setOption('merakiOmitDeviceNames', true);
  runCopies(app);
  return app;
}
const test1 = (app) => app.ctx.Views.testConnections().results.filter((x) => x.system === 'Meraki')[0];

test('Test connections names the organization\'s networks; a wrong organization (404 to everything) or no network at all fails it', () => {
  const app = copied();
  const ok = test1(app);
  assert.strictEqual(ok.ok, true);
  assert.match(ok.text, /Answered: the organization has \d+ networks?\./);
  app.ctx.FakeControl.fail({ system: 'meraki', method: 'listNetworks', status: 404, times: 5 });
  const bad = test1(app);
  assert.strictEqual(bad.ok, false);
  assert.match(bad.text, /Meraki 404/);
  app.ctx.FakeControl.clearFailures();
  app.ctx.FakeControl.fail({ system: 'meraki', method: 'listNetworks', status: 'empty', times: 5 });
  assert.match(test1(app).text, /lists no network for this organization: check MERAKI_ORG_ID/);
});

test('the real layer says what a Meraki 404 can mean', () => {
  const app = makeApp({ seed: false, props: Object.assign({ SERVICES: 'real' }, KEYS) });
  app.ctx.UrlFetchApp = { fetch: () => ({ getResponseCode: () => 404, getContentText: () => '{"errors":["Not found"]}', getHeaders: () => ({}) }) };
  assert.throws(() => app.ctx.Services.meraki().listNetworks(), (e) => e.status === 404 && /wrong organization ID or a key with no access/.test(e.message));
  assert.strictEqual(app.ctx.Services.meraki().searchClient('02:00:00:00:00:01'), null, 'a MAC Meraki never saw is still "not seen"');
});

test('a Meraki copy with a wrong organization fails with the reason and keeps every last-seen time; the alert says so', () => {
  const app = copied();
  app.district({ alertEmails: 'admin1@nssk12.org' });
  const seen = () => app.rows('Meraki_Copy').filter((x) => x.lastSeen).length;
  const before = seen();
  assert.ok(before > 5);
  app.ctx.FakeControl.fail({ system: 'meraki', method: '*', status: 404, times: 500 });
  runCopies(app, ['merakiLoaners']);
  const s = app.ctx.Copies.status('merakiLoaners');
  assert.strictEqual(s.state, 'failed');
  assert.match(s.error, /Meraki 404/);
  assert.strictEqual(seen(), before);
  assert.match(app.ctx.FakeControl.mail()[0].subject, /Meraki.*copy failed/);
});

test('documented answer: the Network card and the Meraki copy name the access point through one lookup, kept for later pages', () => {
  const app = copied(true);
  const m = app.ctx.Services.meraki(), asked = [];
  const lookup = m.getDevicesByMac;
  m.getDevicesByMac = (macs) => { asked.push(macs.length); return lookup(macs); };
  const withAp = app.rows('Meraki_Copy').filter((r) => r.ap);
  assert.ok(withAp.length > 5, 'the copy has named access points even though clients/search names none');
  assert.ok(withAp.every((r) => /^NPS|^NES|^NHS|AP/i.test(r.ap)));
  const net = app.ctx.Views.network(withAp[0].serial);
  assert.ok(net.ap, 'the card names it');
  assert.match(net.seenBy[0].where, /AP/);
  const first = asked.length;
  app.ctx.Views.network(withAp[0].serial);
  assert.strictEqual(asked.length, first, 'the second page opens from the cache');
});

test('the nightly copy asks for the access point names of a chunk in one call', () => {
  const app = makeApp({ as: ADMIN });
  app.ctx.FakeControl.setOption('merakiOmitDeviceNames', true);
  const m = app.ctx.Services.meraki(), asked = [];
  const lookup = m.getDevicesByMac;
  m.getDevicesByMac = (macs) => { asked.push(macs.length); return lookup(macs); };
  runCopies(app, ['gadminDevices', 'pdqDevices']);
  runCopies(app, ['merakiLoaners']);
  const rows = app.rows('Meraki_Copy').length;
  assert.ok(asked.length >= 1 && asked.length <= Math.ceil(rows / 40) + 1, asked.length + ' lookups for ' + rows + ' devices');
  assert.ok(asked.every((n) => n <= 40), 'at most 40 a call');
});

test('Meraki cannot say the access point name: the card still shows the network and the copy still ends ok', () => {
  const app = copied(true);
  const serial = app.rows('Meraki_Copy').filter((r) => r.ap)[0].serial;
  Object.keys(app.gas.state.cache).forEach((k) => { if (/^ap:/.test(k)) delete app.gas.state.cache[k]; });
  app.ctx.FakeControl.fail({ system: 'meraki', method: 'getDevicesByMac', status: 503, times: 99 });
  const net = app.ctx.Views.network(serial);
  assert.strictEqual(net.ap, '');
  assert.ok(net.seen && net.network);
  Object.keys(app.gas.state.cache).forEach((k) => { if (/^ap:/.test(k)) delete app.gas.state.cache[k]; });
  runCopies(app, ['merakiLoaners']);
  assert.strictEqual(app.ctx.Copies.status('merakiLoaners').state, 'ok');
});

test('the real layer asks for 40 MACs a call at most, within the 2,082 characters a URL may hold', () => {
  const app = makeApp({ seed: false, props: Object.assign({ SERVICES: 'real' }, KEYS) });
  const urls = [];
  app.ctx.UrlFetchApp = { fetch: (u) => { urls.push(u); return { getResponseCode: () => 200, getContentText: () => '[{"mac":"aa","name":"AP"}]', getHeaders: () => ({}) }; } };
  const macs = Array.from({ length: 100 }, (_, i) => '02:5e:00:00:' + String(i).padStart(2, '0') + ':ff');
  const out = app.ctx.Services.meraki().getDevicesByMac(macs);
  assert.strictEqual(urls.length, 3);
  assert.ok(urls.every((u) => u.length < 2082), Math.max.apply(null, urls.map((u) => u.length)) + ' characters');
  assert.strictEqual(out.length, 3);
  assert.deepStrictEqual(Array.from(app.ctx.Services.meraki().getDevicesByMac([])), []);
});
