// Anything that deletes or updates a row by its number reads that row inside the lock, as Actions.run does. These tests
// move rows between the read and the write by wrapping the lock: whatever runs before the lock is taken has happened
// when the action reads (review H2).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(as || ADMIN);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}
// Runs `mutate` once, just before the next lock is taken: another technician's change landing between this one's read and write.
function beforeNextLock(app, mutate) {
  const S = app.ctx.Store, orig = S.withLock;
  let fired = false;
  S.withLock = function (fn) {
    if (!fired) { fired = true; S.withLock = orig; mutate(); }
    return orig.call(S, fn);
  };
}
const hidden = (app) => app.rows('Audit_Hidden').map((h) => h.findingId);
const putHidden = (app, ids, until) => app.ctx.Store.commit({ appends: ids.map((id) => ({ tab: 'Audit_Hidden', record: { findingId: id, tech: TECH, when: '2026-01-01T00:00:00Z', note: '', until: until === undefined ? '' : until } })) });
const dropRow = (app, tab, serialOrId, key) => {
  const row = app.ctx.Store.read(tab).find((r) => r[key] === serialOrId);
  app.ctx.Store.commit({ deletes: [{ tab, row: row._row }] });
};

// --- Audit: hide and unhide ---------------------------------------------------------------------------------

test('Hide for a device replaces an expired exception: a row above it removed meanwhile does not make it delete the wrong row', () => {
  const app = fresh(TECH);
  putHidden(app, ['device:swap:FXAAAA01']); // row 2: another exception, with no end
  app.ctx.Store.commit({ appends: [{ tab: 'Audit_Hidden', record: { findingId: 'device:swap:FXBBBB02', tech: TECH, when: '2026-01-01T00:00:00Z', note: 'old', until: '2020-01-01' } }] }); // row 3, expired
  putHidden(app, ['device:swap:FXCCCC03']); // row 4
  beforeNextLock(app, () => dropRow(app, 'Audit_Hidden', 'device:swap:FXAAAA01', 'findingId')); // the row above is gone: BBBB is row 2 now
  const r = app.call('hideForDevice', 'swap', 'FXBBBB02', 'again', 0);
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.deepStrictEqual(plain(hidden(app).sort()), ['device:swap:FXBBBB02', 'device:swap:FXCCCC03'], 'the expired row went, the unrelated one stayed');
  assert.strictEqual(app.rows('Audit_Hidden').filter((h) => h.findingId === 'device:swap:FXBBBB02')[0].note, 'again');
});

test('Hide for a person (and the others in a swap) reads its expired rows inside the lock too', () => {
  const app = fresh(TECH);
  putHidden(app, ['person:swap:a1@nssk12.org']);
  app.ctx.Store.commit({ appends: [{ tab: 'Audit_Hidden', record: { findingId: 'person:swap:b2@nssk12.org', tech: TECH, when: '2026-01-01T00:00:00Z', note: 'old', until: '2020-01-01' } }] });
  putHidden(app, ['person:swap:c3@nssk12.org']);
  beforeNextLock(app, () => dropRow(app, 'Audit_Hidden', 'person:swap:a1@nssk12.org', 'findingId'));
  const r = app.call('hideForPerson', 'swap', 'b2@nssk12.org', 'again', 0, []);
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.deepStrictEqual(plain(hidden(app).sort()), ['person:swap:b2@nssk12.org', 'person:swap:c3@nssk12.org']);
  assert.strictEqual(app.rows('Audit_Hidden').filter((h) => h.findingId === 'person:swap:b2@nssk12.org')[0].note, 'again');
});

test('Unhide reads its rows inside the lock: it removes the one it was asked to, whatever moved above it', () => {
  const app = fresh(TECH);
  putHidden(app, ['device:swap:FXAAAA01', 'device:swap:FXBBBB02', 'device:swap:FXCCCC03']);
  beforeNextLock(app, () => dropRow(app, 'Audit_Hidden', 'device:swap:FXAAAA01', 'findingId'));
  const r = app.call('unhideFinding', 'device:swap:FXBBBB02');
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.deepStrictEqual(plain(hidden(app)), ['device:swap:FXCCCC03']);
});

test('Hide for a device when someone just did the same: it says OK and writes nothing twice', () => {
  const app = fresh(TECH);
  beforeNextLock(app, () => putHidden(app, ['device:swap:FXBBBB02']));
  const r = app.call('hideForDevice', 'swap', 'FXBBBB02', '', 0);
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.deepStrictEqual(plain(hidden(app)), ['device:swap:FXBBBB02']);
  assert.ok(!app.rows('Log').some((l) => l.field === 'hidden for a device'), 'no second Log line');
});

// --- Management: retiring a school --------------------------------------------------------------------------

function withTmp(app) {
  const list = app.call('schoolsState').value.schools;
  assert.ok(!app.call('saveSchools', list.concat([{ code: 'TMP', name: 'Temporary school' }])).error);
  const add = (serial, school, number) => {
    const r = app.call('addDevice', { serial, school, role: 'library loaner', number, model: 'Chromebook 3110' }).value;
    assert.ok(r.ok, JSON.stringify(r));
  };
  add('FXOTHER01', 'NPS', 'L81');
  add('FXTMP0001', 'TMP', 'L1');
  assert.ok(app.call('deleteDevice', 'FXOTHER01', 'e-waste: cracked', {}).value.ok); // Deleted_Devices row 2
  assert.ok(app.call('deleteDevice', 'FXTMP0001', 'e-waste: cracked', {}).value.ok); // row 3
  return () => app.call('schoolsState').value.schools.filter((s) => s.code !== 'TMP');
}

test('Retiring a school moves its deleted devices by the rows they are in when the lock is taken: an Undelete meanwhile shifts nothing wrongly', () => {
  const app = fresh();
  const without = withTmp(app);
  assert.deepStrictEqual(plain(app.rows('Deleted_Devices').map((d) => d.serial)), ['FXOTHER01', 'FXTMP0001']);
  beforeNextLock(app, () => dropRow(app, 'Deleted_Devices', 'FXOTHER01', 'serial')); // Undelete: the TMP row moves up to row 2
  const out = app.call('saveSchools', without(), { deletedTo: 'NES' });
  assert.ok(!out.error, out.error);
  const rows = app.rows('Deleted_Devices');
  assert.deepStrictEqual(plain(rows.map((d) => [d.serial, d.school])), [['FXTMP0001', 'NES']], 'one row, moved: no copy left behind, none made');
  assert.match(rows[0].lastKnown, /Was at TMP/);
});

test('A device added at the school being retired between the read and the write stops the retire', () => {
  const app = fresh();
  const without = withTmp(app);
  beforeNextLock(app, () => {
    const r = app.call('addDevice', { serial: 'FXLATE001', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value;
    assert.ok(r.ok, JSON.stringify(r));
  });
  const out = app.call('saveSchools', without(), { deletedTo: 'NES' });
  assert.match(out.error, /TMP still holds 1 device, so it cannot be retired/);
  assert.ok(app.call('schoolsState').value.schools.some((s) => s.code === 'TMP'), 'still a school');
  assert.deepStrictEqual(plain(app.rows('Deleted_Devices').map((d) => [d.serial, d.school])), [['FXOTHER01', 'NPS'], ['FXTMP0001', 'TMP']], 'nothing moved');
});
