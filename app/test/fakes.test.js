// T11: the fake GAdmin, PDQ, Meraki and IIQ users behave like the real APIs:
// paging, query, limits, OUs, state that persists, failure injection, usage
// played forward, and the fake-data Sheet the test copy in Google uses.
'use strict';

const assert = require('assert');
const { makeApp, fixtures } = require('../local/app');
const { FakeBook } = require('../local/gas-fakes');

const plain = (x) => JSON.parse(JSON.stringify(x));
const fresh = (props) => makeApp({ seed: false, props });
function allPages(call) {
  const out = [];
  let token;
  let pages = 0;
  do { const r = call(token); out.push(...(r.chromeosdevices || r.users || r.data)); token = r.nextPageToken; pages += 1; } while (token);
  return { list: out, pages };
}
function threw(fn) { try { fn(); } catch (e) { return e; } assert.fail('expected an error'); }

// ---------- paging ----------

test('GAdmin devices page like the Directory API: default 100, at most 300, opaque tokens', () => {
  const g = fresh().ctx.Services.gadmin();
  assert.strictEqual(g.listDevices({}).chromeosdevices.length, 100);
  assert.strictEqual(g.listDevices({ maxResults: 1000 }).chromeosdevices.length, 300);
  const { list, pages } = allPages((t) => g.listDevices({ maxResults: 300, pageToken: t }));
  assert.strictEqual(pages, 2);
  assert.strictEqual(new Set(list.map((d) => d.serialNumber)).size, fixtures.load().fakes.gadminDevices.length);
  const t = g.listDevices({ maxResults: 50 }).nextPageToken;
  assert.doesNotMatch(t, /^\d+$/);
  const e = threw(() => g.listDevices({ maxResults: 50, pageToken: t, query: 'status:provisioned' }));
  assert.strictEqual(e.status, 400);
  assert.strictEqual(threw(() => g.listDevices({ pageToken: '100' })).reason, 'invalid');
});

test('GAdmin users page up to 500; PDQ up to 100; IIQ users up to 1000', () => {
  const S = fresh().ctx.Services;
  assert.strictEqual(S.gadmin().listUsers({ maxResults: 999 }).users.length, 500);
  assert.strictEqual(S.gadmin().listUsers({}).users.length, 100);
  const pdq = allPages((t) => S.pdq().listDevices({ maxResults: 15, pageToken: t }));
  assert.strictEqual(pdq.pages, 7);
  assert.strictEqual(pdq.list.length, 96);
  assert.strictEqual(S.pdq().listDevices({ maxResults: 500 }).data.length, 96);
  const iiq = allPages((t) => S.iiqUsers().listUsers({ maxResults: 200, pageToken: t }));
  assert.strictEqual(iiq.list.length, 551);
});

// ---------- query ----------

test('device query: id:, status:, asset_id:, user:, recent_user:, wifi_mac:, terms combine with AND', () => {
  const g = fresh().ctx.Services.gadmin();
  const q = (query, more) => plain(g.listDevices(Object.assign({ query, maxResults: 300 }, more)).chromeosdevices.map((d) => d.serialNumber));
  assert.deepStrictEqual(q('id:fxvm0s'), ['FXVM0SD']);
  assert.strictEqual(threw(() => q('id:FX')).status, 400); // at least 3 characters
  assert.strictEqual(q('status:deprovisioned').length, 3);
  assert.strictEqual(q('status:disabled').length, 1);
  assert.ok(q('asset_id:L1').length >= 11); // L1, L10…L19
  assert.ok(q('user:astella').includes('FXVM0SD')); // a word of "astella@nssk12.org"
  assert.deepStrictEqual(q('wifi_mac:02:f1:12:f1:2e:9b'), ['FXVM0SD']);
  assert.ok(q('recent_user:aalbon34@nssk12.org').includes('FXVM0SD'));
  assert.deepStrictEqual(q('recent_user:aalbon34@nssk12.org status:deprovisioned'), []);
  assert.strictEqual(threw(() => q('colour:red')).status, 400);
  const inOu = q('', { orgUnitPath: 'NPS/Students/2034' });
  assert.ok(inOu.includes('FXVM0SD'));
  assert.deepStrictEqual(q('', { orgUnitPath: '/NPS' }), []); // no devices directly in /NPS
  assert.ok(q('', { orgUnitPath: '/NPS', includeChildOrgunits: true }).length > inOu.length);
  assert.ok(q('aue:2031-06-01').length > 0);
  const early = q('aue:..2030-12-31');
  assert.ok(early.length > 0 && early.length < q('').length);
  early.forEach((s) => assert.ok(g.getDevice(s).autoUpdateThrough <= '2030-12-31', s));
});

test('user query: email: (with * prefix), isSuspended=, orgUnitPath= with sub-OUs', () => {
  const g = fresh().ctx.Services.gadmin();
  const q = (query) => plain(g.listUsers({ query, maxResults: 500 }).users.map((u) => u.primaryEmail));
  assert.deepStrictEqual(q('email:aalbon34@nssk12.org'), ['aalbon34@nssk12.org']);
  assert.ok(q('email:aal*').includes('aalbon34@nssk12.org'));
  assert.deepStrictEqual(q('email:aal'), []);
  assert.strictEqual(q('isSuspended=true').length, 1);
  const ou = q("orgUnitPath='/NPS/Students/2034'");
  assert.ok(ou.includes('aalbon34@nssk12.org'));
  assert.ok(q("orgUnitPath='/NPS'").length > ou.length);
  assert.strictEqual(threw(() => q('shoeSize:9')).status, 400);
});

// ---------- patch, limits, leading zeros ----------

test('patch enforces 100/200/200/500 and refuses other fields, leaving the record as it was', () => {
  const g = fresh().ctx.Services.gadmin();
  const before = plain(g.getDevice('FXVM0SD'));
  const ok = { annotatedUser: 'u'.repeat(100), annotatedLocation: 'l'.repeat(200), annotatedAssetId: 'a'.repeat(200), notes: 'n'.repeat(500) };
  for (const [f, v] of Object.entries(ok)) {
    const e = threw(() => g.patchDevice('FXVM0SD', { [f]: v + 'x' }));
    assert.strictEqual(e.status, 400, f);
    assert.match(e.message, new RegExp(f + ' is longer than ' + v.length));
  }
  assert.strictEqual(threw(() => g.patchDevice('FXVM0SD', { orgUnitPath: '/NPS' })).status, 400);
  assert.strictEqual(threw(() => g.patchDevice('FXVM0SD', { notes: 'ok', annotatedUser: 'u'.repeat(101) })).status, 400);
  assert.deepStrictEqual(plain(g.getDevice('FXVM0SD')), before);
  assert.strictEqual(threw(() => g.patchDevice('FXNOPE1', { notes: 'x' })).status, 404);
  const after = g.patchDevice('FXVM0SD', ok);
  for (const f of Object.keys(ok)) assert.strictEqual(after[f], ok[f]);
});

test('Asset IDs keep leading zeros, and "" clears a field (the API then leaves it out)', () => {
  const g = fresh().ctx.Services.gadmin();
  g.patchDevice('FXVM0SD', { annotatedAssetId: '007' });
  assert.strictEqual(g.getDevice('FXVM0SD').annotatedAssetId, '007');
  assert.deepStrictEqual(plain(g.listDevices({ query: 'asset_id:007' }).chromeosdevices.map((d) => d.serialNumber)), ['FXVM0SD']);
  g.patchDevice('FXVM0SD', { annotatedAssetId: '', annotatedUser: '' });
  const d = g.getDevice('FXVM0SD');
  assert.ok(!('annotatedAssetId' in d) && !('annotatedUser' in d));
});

// ---------- OUs ----------

test('OUs by path or ID: get, list, and move into them (the tool never creates one; a test does)', () => {
  const app = fresh();
  const g = app.ctx.Services.gadmin();
  const byPath = g.getOrgUnit('/NPS/Students/2034');
  assert.deepStrictEqual(plain(g.getOrgUnit(byPath.orgUnitId)), plain(byPath));
  assert.deepStrictEqual(plain(g.getOrgUnit('NPS/Students/2034')), plain(byPath));
  assert.strictEqual(g.getOrgUnit('/Nowhere'), null);
  const kids = g.listOrgUnits({ orgUnitPath: '/NPS', type: 'children' }).organizationUnits;
  assert.ok(kids.length > 0 && kids.every((o) => o.parentOrgUnitPath === '/NPS'));
  assert.ok(g.listOrgUnits({ orgUnitPath: '/NPS', type: 'all' }).organizationUnits.length > kids.length);

  // The tool never creates an OU, so the fake has no insertOrgUnit: a test makes the OU it needs through FakeControl.
  assert.strictEqual(g.insertOrgUnit, undefined);
  const made = app.ctx.FakeControl.addOrgUnit({ name: 'Test Cart', parentOrgUnitId: g.getOrgUnit('/NPS/Students').orgUnitId, description: 'fixture' });
  assert.strictEqual(made.orgUnitPath, '/NPS/Students/Test Cart');
  assert.match(made.orgUnitId, /^id:/);
  assert.strictEqual(threw(() => app.ctx.FakeControl.addOrgUnit({ name: 'Test Cart', parentOrgUnitPath: '/NPS/Students' })).status, 409);
  assert.strictEqual(threw(() => app.ctx.FakeControl.addOrgUnit({ name: 'X', parentOrgUnitPath: '/Nowhere' })).status, 400);

  assert.deepStrictEqual(plain(g.moveDevices(['FXVM0SD'], made.orgUnitId)), [{ serial: 'FXVM0SD', result: 'done' }]);
  assert.strictEqual(g.getDevice('FXVM0SD').orgUnitPath, '/NPS/Students/Test Cart');
  assert.strictEqual(g.getDevice('FXVM0SD').orgUnitId, made.orgUnitId);
  g.moveDevices(['FXVM0SD'], 'NPS/Students/2034');
  assert.strictEqual(g.getDevice('FXVM0SD').orgUnitId, byPath.orgUnitId);
  assert.deepStrictEqual(plain(g.moveDevices(['FXVM0SD'], '/Nowhere')), [{ serial: 'FXVM0SD', result: 'refused', status: 400, reason: 'invalid', call: 'm0' }]); // `call` tags the whole-call failure: one failed call counts once (rule 72)
});

// ---------- partial failure in a move ----------

function npsSerials(g, n) {
  return g.listDevices({ orgUnitPath: '/NPS', includeChildOrgunits: true, query: 'status:provisioned', maxResults: 300 })
    .chromeosdevices.slice(0, n).map((d) => d.serialNumber);
}

test('a 50-device move that times out partway: 20 moved, all 50 answered "unknown"', () => {
  const app = fresh();
  const g = app.ctx.Services.gadmin();
  const serials = npsSerials(g, 50);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'moveDevices', status: 'timeout', after: 20 });
  const res = g.moveDevices(serials, '/NPS/Students/Spares');
  assert.strictEqual(res.length, 50);
  assert.ok(res.every((r) => r.result === 'unknown' && r.reason === 'timeout'));
  const moved = serials.filter((s) => g.getDevice(s).orgUnitPath === '/NPS/Students/Spares');
  assert.deepStrictEqual(moved, serials.slice(0, 20));
  // The rule was used up: a retry moves the rest.
  assert.ok(g.moveDevices(serials, '/NPS/Students/Spares').every((r) => r.result === 'done'));
});

test('a 120-device move goes 50 at a time; a refused middle call moves none of its 50', () => {
  const app = fresh();
  const g = app.ctx.Services.gadmin();
  const serials = npsSerials(g, 120);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'moveDevices', status: 403, skip: 1 });
  const res = g.moveDevices(serials, '/NPS/Students/Spares');
  const by = (a, b) => res.slice(a, b).map((r) => r.result);
  assert.ok(by(0, 50).every((r) => r === 'done'));
  assert.ok(by(50, 100).every((r) => r === 'refused'));
  assert.strictEqual(res[50].reason, 'userRateLimitExceeded');
  assert.ok(by(100, 120).every((r) => r === 'done'));
  assert.notStrictEqual(g.getDevice(serials[60]).orgUnitPath, '/NPS/Students/Spares');
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'moveDevices', status: 503 });
  assert.ok(g.moveDevices(serials.slice(0, 3), '/NPS').every((r) => r.result === 'unknown' && r.reason === 'backendError'));
});

// ---------- deprovision ----------

test('deprovision needs a reason, changes status once, and shows in the next list', () => {
  const g = fresh().ctx.Services.gadmin();
  assert.strictEqual(threw(() => g.deprovisionDevice('FXVM0SD', 'bored')).status, 400);
  assert.strictEqual(g.deprovisionDevice('FXVM0SD', 'retiring_device').status, 'DEPROVISIONED');
  assert.match(threw(() => g.deprovisionDevice('FXVM0SD', 'retiring_device')).message, /Illegal device state transition/);
  assert.strictEqual(g.listDevices({ query: 'status:deprovisioned' }).chromeosdevices.length, 4);
  assert.strictEqual(threw(() => g.deprovisionDevice('FXNOPE1', 'retiring_device')).status, 404);
});

// ---------- users ----------

test('GAdmin users: get by email or alias, suspended and OU in the record', () => {
  const g = fresh().ctx.Services.gadmin();
  const all = g.listUsers({ maxResults: 500 }).users;
  const withAlias = all.find((u) => u.aliases);
  assert.strictEqual(g.getUser(withAlias.aliases[0]).primaryEmail, withAlias.primaryEmail);
  assert.strictEqual(g.getUser(withAlias.primaryEmail.toUpperCase()).primaryEmail, withAlias.primaryEmail);
  const s = all.find((u) => u.suspended);
  assert.strictEqual(g.getUser(s.primaryEmail).suspended, true);
  assert.strictEqual(g.getUser('aalbon34@nssk12.org').orgUnitPath, '/NPS/Students/2034');
  assert.strictEqual(g.getUser('nobody@nssk12.org'), null);
});

// ---------- state persists ----------

test('state persists across calls and fresh service objects', () => {
  const app = fresh();
  const S = app.ctx.Services;
  S.gadmin().patchDevice('FXVM0SD', { notes: 'kept' });
  S.gadmin().moveDevices(['FXVM0SD'], '/NPS/Students/Spares');
  app.ctx.FakeControl.fail({ system: 'pdq', method: 'getDevice', status: 500, skip: 1 });
  S.reset();
  app.ctx.FakeStore.forget();
  const d = S.gadmin().getDevice('FXVM0SD');
  assert.strictEqual(d.notes, 'kept');
  assert.strictEqual(d.orgUnitPath, '/NPS/Students/Spares');
  assert.ok(S.pdq().getDevice('FXAQMQL'));
  S.reset();
  assert.strictEqual(threw(() => S.pdq().getDevice('FXAQMQL')).status, 500);
  app.ctx.FakeControl.reset();
  assert.strictEqual(S.gadmin().getDevice('FXVM0SD').notes, undefined);
});

// ---------- failure injection ----------

test('GAdmin answers rate limits with 403 and a reason; reasons can be set', () => {
  const app = fresh();
  const C = app.ctx.FakeControl;
  const g = app.ctx.Services.gadmin();
  C.fail({ system: 'gadmin', method: 'listDevices', status: 403 });
  const e = threw(() => g.listDevices({}));
  assert.deepStrictEqual([e.system, e.status, e.reason], ['GAdmin', 403, 'userRateLimitExceeded']);
  assert.match(e.message, /^GAdmin 403 userRateLimitExceeded: Rate limit exceeded$/);
  assert.strictEqual(g.listDevices({}).chromeosdevices.length, 100); // used up
  C.fail({ system: 'gadmin', method: '*', status: 403, reason: 'forbidden', times: 2 });
  assert.strictEqual(threw(() => g.getUser('aalbon34@nssk12.org')).reason, 'forbidden');
  assert.strictEqual(threw(() => g.getDevice('FXVM0SD')).reason, 'forbidden');
  assert.ok(g.getDevice('FXVM0SD'));
});

test('429 carries retryAfter; 5xx; timeouts; empty-but-200 lists', () => {
  const app = fresh();
  const C = app.ctx.FakeControl;
  const S = app.ctx.Services;
  C.fail({ system: 'meraki', method: 'searchClient', status: 429, retryAfter: 3 });
  const e429 = threw(() => S.meraki().searchClient('02:f1:0d:dd:0e:fd'));
  assert.deepStrictEqual([e429.status, e429.reason, e429.retryAfter], [429, 'rateLimited', 3]);
  for (const status of [500, 502, 503]) {
    C.fail({ system: 'pdq', method: 'listDevices', status });
    assert.strictEqual(threw(() => S.pdq().listDevices({})).status, status);
  }
  C.fail({ system: 'iiqUsers', method: 'getUser', status: 'timeout' });
  const t = threw(() => S.iiqUsers().getUser('twolff@nssk12.org'));
  assert.deepStrictEqual([t.status, t.reason, t.timeout], [0, 'timeout', true]);
  C.fail({ system: 'gadmin', method: 'listUsers', status: 'empty' });
  const empty = S.gadmin().listUsers({});
  assert.deepStrictEqual(plain(empty), { users: [] });
  C.fail({ system: 'pdq', method: 'listDevices', status: 'empty' });
  assert.deepStrictEqual(plain(S.pdq().listDevices({})), { data: [] });
  C.fail({ system: 'meraki', method: 'searchClient', status: 'empty' });
  assert.deepStrictEqual(plain(S.meraki().searchClient('02:f1:0d:dd:0e:fd').records), []);
  assert.deepStrictEqual(plain(C.failures()), []);
});

test('a write that times out may still land (patch, deprovision)', () => {
  const app = fresh();
  const C = app.ctx.FakeControl;
  const g = app.ctx.Services.gadmin();
  C.fail({ system: 'gadmin', method: 'patchDevice', status: 'timeout' });
  assert.strictEqual(threw(() => g.patchDevice('FXVM0SD', { notes: 'landed' })).status, 0);
  assert.strictEqual(g.getDevice('FXVM0SD').notes, 'landed');
  C.fail({ system: 'gadmin', method: 'deprovisionDevice', status: 'timeout' });
  threw(() => g.deprovisionDevice('FXVM0SD', 'retiring_device'));
  assert.strictEqual(g.getDevice('FXVM0SD').status, 'DEPROVISIONED');
});

test('a failure rule must name a known system and a real failure', () => {
  const C = fresh().ctx.FakeControl;
  assert.throws(() => C.fail({ system: 'iiq', status: 500 }), /unknown system/);
  assert.throws(() => C.fail({ system: 'pdq', status: 200 }), /4xx, 5xx, timeout, empty or short/);
});

// ---------- Meraki ----------

test('Meraki: clients/search by MAC, several networks, 404 as null, devices?macs[]', () => {
  const app = fresh();
  const m = app.ctx.Services.meraki();
  const mc = fixtures.load().fakes.merakiClients;
  const multi = Object.keys(mc).find((k) => mc[k].records.length > 1);
  assert.ok(m.searchClient(multi.toUpperCase()).records.length > 1);
  assert.strictEqual(m.searchClient(multi.replace(/:/g, '')).mac, multi);
  assert.strictEqual(m.searchClient('02:f1:00:00:00:00'), null);
  const rec = m.searchClient('02:f1:0d:dd:0e:fd').records[0];
  assert.strictEqual(rec.recentDeviceName, 'NPS-AP-123');
  const devs = plain(m.getDevicesByMac([rec.recentDeviceMac, '02:5e:00:00:00:00']));
  assert.strictEqual(devs.length, 1);
  assert.deepStrictEqual([devs[0].name, devs[0].mac, devs[0].productType, devs[0].networkId], ['NPS-AP-123', rec.recentDeviceMac, 'wireless', rec.network.id]);
  // The documented answer names the access point's MAC and not its name (merakiOmitDeviceNames); the name is in devices?macs[]=.
  app.ctx.FakeControl.setOption('merakiOmitDeviceNames', true);
  const bare = m.searchClient('02:f1:0d:dd:0e:fd').records[0];
  assert.ok(!('recentDeviceName' in bare) && !('recentDeviceSerial' in bare) && bare.recentDeviceMac);
});

// ---------- usage evidence ----------

test('recent users, active time and lastSync come from usage-truth.json and match the fixtures today', () => {
  const g = fresh().ctx.Services.gadmin();
  const fx = fixtures.load().fakes.gadminDevices;
  for (const want of fx) {
    const got = plain(g.getDevice(want.serialNumber));
    assert.deepStrictEqual(got.recentUsers, want.recentUsers, want.serialNumber + ' recentUsers');
    assert.deepStrictEqual(got.activeTimeRanges, want.activeTimeRanges, want.serialNumber + ' activeTimeRanges');
    assert.strictEqual(got.lastSync, want.lastSync, want.serialNumber);
  }
});

test('playing days forward moves the 30-day window and adds the week-ago pattern', () => {
  const app = fresh();
  const C = app.ctx.FakeControl;
  const g = app.ctx.Services.gadmin();
  const before = plain(g.getDevice('FXVM0SD').activeTimeRanges);
  assert.strictEqual(C.today(), '2026-12-09');
  assert.strictEqual(C.playDays(7), '2026-12-16');
  const after = plain(g.getDevice('FXVM0SD').activeTimeRanges);
  assert.ok(after.every((r) => r.date >= '2026-11-16' && r.date < '2026-12-16'));
  assert.ok(after.some((r) => r.date >= '2026-12-09'));
  assert.notDeepStrictEqual(after, before);
  assert.ok(g.getDevice('FXVM0SD').lastSync >= '2026-12-14');
  // A deprovisioned device gains no use.
  const dep = g.listDevices({ query: 'status:deprovisioned' }).chromeosdevices[0];
  assert.ok(!(dep.activeTimeRanges || []).some((r) => r.date >= '2026-12-09'));
});

test('a scripted session makes a new recent user; repeat:false plays idle days', () => {
  const app = fresh();
  const C = app.ctx.FakeControl;
  const g = app.ctx.Services.gadmin();
  C.addSession('FXVM0SD', '2026-12-09', 'twolff@nssk12.org', 45);
  assert.notStrictEqual(g.getDevice('FXVM0SD').recentUsers[0].email, 'twolff@nssk12.org'); // today is not over yet
  C.playDays(1, { repeat: false });
  const d = g.getDevice('FXVM0SD');
  assert.strictEqual(d.recentUsers[0].email, 'twolff@nssk12.org');
  assert.deepStrictEqual(plain(d.activeTimeRanges.slice(-1)), [{ activeTime: 45 * 60000, date: '2026-12-09' }]);
  assert.strictEqual(g.listDevices({ query: 'recent_user:twolff@nssk12.org' }).chromeosdevices.length >= 1, true);
});

// ---------- IIQ users ----------

test('IIQ users fixture: every F1 person once, IIQ field names, matched by email', () => {
  const app = fresh();
  const iiq = app.ctx.Services.iiqUsers();
  const { students, staff } = fixtures.load().identity;
  const list = allPages((t) => iiq.listUserRecords({ maxResults: 1000, pageToken: t })).list;
  assert.strictEqual(list.length, students.length + staff.length);
  // The light list (POST /users/list) has twelve fields and no Grade, IsActive or IsDeleted; the full record has them.
  const light = allPages((t) => iiq.listUsers({ maxResults: 1000, pageToken: t })).list;
  assert.strictEqual(light.length, list.length);
  assert.ok(light.every((u) => !('Grade' in u) && !('IsActive' in u) && !('IsDeleted' in u) && 'Email' in u && 'RoleName' in u));
  assert.ok(list.every((u) => !('CreatedDate' in u) && !('Username' in u) && 'IsDeleted' in u), 'the full record is cut to the fields the tool uses');
  const ids = new Set(list.map((u) => u.SchoolIdNumber));
  students.forEach((s) => assert.ok(ids.has(s.Student_Number)));
  staff.forEach((s) => assert.ok(ids.has(s.Staff_ID)));
  for (const f of ['UserId', 'FirstName', 'LastName', 'Email', 'SchoolIdNumber', 'Grade', 'LocationName', 'RoleName', 'IsActive']) {
    assert.ok(list.every((u) => f in u), f);
  }
  const k = students.find((s) => s.Grade_Level === '0');
  assert.strictEqual(list.find((u) => u.SchoolIdNumber === k.Student_Number).Grade, 'K');
  const w = iiq.getUser('TWolff@nssk12.org');
  assert.deepStrictEqual([w.SchoolIdNumber, w.Grade, w.RoleName, w.LocationName], ['9065', '', 'Staff', 'High school']);
  assert.strictEqual(iiq.getUser('nobody@nssk12.org'), null);
});

// ---------- the fake-data Sheet (test copy in Google) ----------

function sheetApp(book) {
  const app = fresh({ FAKE_DATA_SHEET_ID: 'fake-data' });
  if (!book) {
    book = new FakeBook('fake-data', app.gas.state.owner);
    app.gas.books['fake-data'] = book;
    app.ctx.FakeStore.seedSheet('fake-data', app.ctx.FIXTURES);
  }
  app.gas.books['fake-data'] = book;
  return { app, book };
}

test('fake-data Sheet: one tab per collection, one record per row, each within a cell', () => {
  const { book } = sheetApp();
  const fx = fixtures.load().fakes;
  assert.strictEqual(book.tab('gadminDevices').length, fx.gadminDevices.length + 1);
  assert.deepStrictEqual(book.tab('gadminDevices')[0], ['key', 'json']);
  assert.strictEqual(book.tab('usageTruth').length, Object.keys(fx.usageTruth).length + 1);
  assert.strictEqual(book.tab('iiqUsers').length, fx.iiqUsers.length + 1);
  for (const s of book.getSheets()) for (const r of s.rows) assert.ok(String(r[1]).length <= 50000, s.name + ' ' + r[0]);
});

test('fake-data Sheet: the fakes read and change it, and a new execution sees the change', () => {
  const first = sheetApp();
  const S = first.app.ctx.Services;
  assert.strictEqual(first.app.ctx.FakeStore.open().kind, 'sheet');
  S.gadmin().patchDevice('FXVM0SD', { annotatedAssetId: '0042' });
  S.gadmin().moveDevices(['FXVM0SD'], '/NPS/Students/Spares');
  first.app.ctx.FakeControl.fail({ system: 'gadmin', method: 'getDevice', status: 503 });
  const row = first.book.tab('gadminDevices').find((r) => r[0] === 'FXVM0SD');
  assert.strictEqual(JSON.parse(row[1]).annotatedAssetId, '0042');

  // A new execution: a new script context over the same Sheet, nothing cached.
  const second = sheetApp(first.book);
  const g2 = second.app.ctx.Services.gadmin();
  assert.strictEqual(threw(() => g2.getDevice('FXVM0SD')).status, 503);
  const d = g2.getDevice('FXVM0SD');
  assert.strictEqual(d.annotatedAssetId, '0042');
  assert.strictEqual(d.orgUnitPath, '/NPS/Students/Spares');
  second.app.ctx.FakeControl.playDays(2);
  assert.strictEqual(sheetApp(first.book).app.ctx.FakeControl.today(), '2026-12-11');
  assert.throws(() => second.app.ctx.FakeControl.reset(), /Re-seed/);
});

test('fake-data Sheet: a record too big for one cell is refused, not cut', () => {
  const { app } = sheetApp();
  assert.throws(() => app.ctx.FakeStore.open().put('control', 'big', 'x'.repeat(50001)), /too big for one cell/);
});

test('without FIXTURES or a fake-data Sheet the fakes say what to set', () => {
  const app = fresh();
  delete app.ctx.FIXTURES;
  assert.throws(() => app.ctx.Services.gadmin(), /set FAKE_DATA_SHEET_ID/);
});
