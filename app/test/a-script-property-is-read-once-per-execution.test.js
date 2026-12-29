// A Script Property read is a service round trip (about 30 ms) and the tool account has 500,000 reads and writes a day, SHEET_ID among
// them. Plan.gadminTarget once read OOD_OU for every Chromebook it planned: 2,000 reads to open the Audit, 320 inside the script lock for
// a 300-device save (review 3, B1). Now every property comes through Settings, which reads all of them in one call per execution.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

// Counts every call that reads Script Properties (getProperty and getProperties) while fn runs.
function countReads(app, fn) {
  const ctx = app.ctx, inner = ctx.PropertiesService.getScriptProperties, n = { reads: 0, byKey: {} };
  ctx.PropertiesService.getScriptProperties = function () {
    const p = inner(), one = p.getProperty, all = p.getProperties;
    p.getProperty = (k) => { n.reads++; n.byKey[k] = (n.byKey[k] || 0) + 1; return one(k); };
    p.getProperties = () => { n.reads++; return all(); };
    return p;
  };
  try { fn(); } finally { ctx.PropertiesService.getScriptProperties = inner; }
  return n;
}

test('no file but Settings.js calls PropertiesService', () => {
  const dir = path.join(__dirname, '..', 'apps-script');
  const bad = fs.readdirSync(dir).filter((f) => /\.js$/.test(f) && f !== 'Settings.js' && !/^(Fake|gas-)/.test(f))
    .filter((f) => /PropertiesService/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepStrictEqual(bad, [], 'these read or write Script Properties without Settings: ' + bad.join(', '));
});

test('opening the Audit reads the Script Properties once, for every Chromebook', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.newExecution();
  let r;
  const n = countReads(app, () => { r = app.call('auditList', ''); });
  assert.ok(!r.error, r.error);
  assert.ok(app.rows('GAdmin_Copy').length > 100, 'the fake data holds Chromebooks to plan');
  assert.ok(n.reads <= 2, n.reads + ' property reads: ' + JSON.stringify(n.byKey));
});

test('a 300-device save reads the Script Properties a few times, not once per device', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  // 300 Chromebooks the copy knows
  const inCopy = new Set(app.rows('GAdmin_Copy').filter((c) => c.status === 'ACTIVE').map((c) => c.serial));
  const list = app.rows('Devices').filter((d) => inCopy.has(d.serial) && d.role === 'assigned').slice(0, 300).map((d) => d.serial);
  assert.ok(list.length >= 150, 'the fake data holds enough devices: ' + list.length);
  app.newExecution();
  let r;
  const n = countReads(app, () => { r = app.call('runBulk', 'unassign', '', list.join('\n')); });
  assert.ok(r.value && r.value.ok, JSON.stringify(r).slice(0, 200));
  assert.ok(n.reads <= 4, n.reads + ' property reads for ' + list.length + ' devices: ' + JSON.stringify(n.byKey));
});

test('an import of 300 new devices reads the Script Properties about as often as an import of 3', () => {
  const reads = (count) => {
    const app = makeApp({ as: ADMIN });
    const lines = ['Serial,Model,School,Role'];
    for (let i = 0; i < count; i++) lines.push('PROPIMP' + String(i).padStart(3, '0') + ',Dell 3120,NPS,spare');
    app.newExecution();
    let r;
    const n = countReads(app, () => { r = app.call('runImport', lines.join('\n'), 'devices', {}); });
    assert.ok(r.value && !r.error, JSON.stringify(r).slice(0, 200));
    return n.reads;
  };
  const small = reads(3), big = reads(300);
  assert.ok(big <= small + 3, 'the count must not grow with the devices: ' + small + ' for 3, ' + big + ' for 300');
  assert.ok(big <= 6, big + ' property reads');
});

test('a write is in the copy at once, and a lock just won shows what another execution wrote', () => {
  const app = makeApp({ as: ADMIN });
  const S = app.ctx.Settings;
  app.newExecution();
  assert.strictEqual(S.get('SOME_KEY'), '');
  S.set('SOME_KEY', 'a');
  assert.strictEqual(S.get('SOME_KEY'), 'a');
  app.gas.state.props.SOME_KEY = 'b'; // another execution
  assert.strictEqual(S.get('SOME_KEY'), 'a', 'the copy is what this execution read');
  app.ctx.Store.withLock(() => assert.strictEqual(S.get('SOME_KEY'), 'b', 'after the lock the property is read again'));
});
