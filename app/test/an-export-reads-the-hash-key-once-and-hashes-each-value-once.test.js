// A Log export hashes about five person cells a row (108,000 on a 20,000-row Log). Each used to read the HASH_KEY Script Property and
// compute an HMAC, though the same few hundred people repeat: now one execution reads the key once and hashes each distinct value
// once (review 2, architecture M7). The key is remembered for that execution only and is never logged, cached or sent to the page.
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const ROWS = 3000;

function fresh() {
  const app = makeApp({ as: ADMIN });
  runCopies(app);
  const people = app.rows('People'), devices = app.rows('Devices'), appends = [];
  for (let i = 0; i < ROWS; i++) {
    const p = people[i % people.length], k = i % 4;
    appends.push({ tab: 'Log', record: { txId: 'tx-' + (1 + Math.floor(i / 4)), when: '2026-02-01T10:00:00.000Z', tech: 'astella@nssk12.org', action: 'Assign',
      serial: devices[i % devices.length].serial, person: p.email, system: 'Record', field: ['person', 'room', 'role', 'number'][k],
      old: k === 0 ? people[(i + 3) % people.length].email : 'x' + (i % 50), 'new': k === 0 ? p.email : 'y' + (i % 50), result: 'done' } });
  }
  app.ctx.Store.commit({ appends });
  // count what the export costs
  app.n = { keyReads: 0, hmacs: 0, hashed: [] };
  // the key is asked for through Settings (the one door to the Script Properties, which reads them all once an execution)
  const settings = app.ctx.Settings, getSetting = settings.get;
  settings.get = (k) => { if (k === 'HASH_KEY') app.n.keyReads++; return getSetting(k); };
  const hmac = app.ctx.Utilities.computeHmacSha256Signature;
  app.ctx.Utilities.computeHmacSha256Signature = (v, key) => { if (key === app.gas.state.props.HASH_KEY) app.n.hmacs++; return hmac(v, key); }; // the hash key's HMACs only (a person token for the Debug_Log uses another key)
  const hash = app.ctx.Views.hash;
  app.ctx.Views.hash = (v) => { app.n.hashed.push(String(v == null ? '' : v).trim().toLowerCase()); return hash(v); };
  return app;
}
const reset = (app) => { app.n.keyReads = 0; app.n.hmacs = 0; app.n.hashed = []; };

for (const kind of ['full', 'ai']) {
  test('a ' + kind + ' Log export reads the hash key once and computes one HMAC for each distinct value', () => {
    const app = fresh();
    reset(app);
    const r = app.call('exportLog', kind);
    assert.ok(r.value && r.value.rows === ROWS, r.error);
    const distinct = new Set(app.n.hashed.filter(String)).size;
    assert.ok(app.n.hashed.length > 5 * distinct, 'the same values repeat: ' + app.n.hashed.length + ' cells, ' + distinct + ' distinct');
    assert.strictEqual(app.n.keyReads, 1);
    assert.strictEqual(app.n.hmacs, distinct);
  });
}

test('the tokens are the keyed hashes they always were', () => {
  const app = fresh();
  const out = app.call('exportLog', 'full').value.csv;
  const key = app.gas.state.props.HASH_KEY;
  assert.ok(key);
  const token = (v) => {
    const bytes = Array.from(crypto.createHmac('sha256', key).update(v.trim().toLowerCase()).digest(), (b) => (b > 127 ? b - 256 : b));
    return app.ctx.Plan.token8(bytes);
  };
  const first = app.rows('People')[0].email;
  assert.ok(out.includes(token(first)), 'the first person\'s token is in the file');
});

test('each execution reads the key again: a key changed by another call is used by the next export, and the old tokens are gone', () => {
  const app = fresh();
  const a = app.call('exportLog', 'full').value.csv;
  reset(app);
  const b = app.call('exportLog', 'full').value.csv;
  assert.strictEqual(a, b);
  assert.strictEqual(app.n.keyReads, 1, 'the second call read the key itself, not the first call\'s memory');
  app.call('changeHashKey');
  const c = app.call('exportLog', 'full').value.csv;
  assert.notStrictEqual(c, b, 'new key, new tokens');
});

test('changing the key inside one execution does not leave the old key in use for the rest of it', () => {
  const app = makeApp({ as: ADMIN });
  const { Store, Views, Settings } = app.ctx;
  Store.memoize(() => {
    const before = Views.hash('Alexander Albon');
    assert.strictEqual(Views.hash('alexander albon '), before, 'case and edge spaces do not matter');
    Views.changeHashKey({ email: ADMIN });
    assert.notStrictEqual(Views.hash('Alexander Albon'), before);
  });
  assert.ok(Settings.get('HASH_KEY_CHANGED'));
});

test('the key is never logged, cached, kept past the execution or sent to the page', () => {
  const app = fresh();
  const r = app.call('exportLog', 'ai');
  const key = app.gas.state.props.HASH_KEY;
  assert.ok(key && key.length > 30);
  const seen = [JSON.stringify(r), JSON.stringify(app.call('status')), JSON.stringify(app.gas.state.cache), require('../local/gas-fakes').captured.lines.join('\n'),
    JSON.stringify(app.rows('Debug_Log')), JSON.stringify(app.rows('Log'))];
  seen.forEach((text, i) => assert.ok(!text.includes(key), 'the hash key shows up in item ' + i));
  assert.strictEqual(app.ctx.Views.hashMemo_, null, 'nothing is remembered once the call is over');
});

test('outside an execution nothing is remembered (code run from the editor reads the key each time)', () => {
  const app = fresh();
  reset(app);
  app.ctx.Views.hash('Alexander Albon'); app.ctx.Views.hash('Alexander Albon');
  assert.strictEqual(app.n.keyReads, 2);
  assert.strictEqual(app.ctx.Views.hashMemo_, null);
});
