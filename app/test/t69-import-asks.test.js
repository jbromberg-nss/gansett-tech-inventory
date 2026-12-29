// T69 (ADR-0005 rules 69, 32, 62, and 5-9 and 17): the imports ask the same questions as Assign. A Devices import
// row with an email asks about a suspended account and a student at another school; a device assignments row asks
// about the school too (suspended and personal were already asked); the Devices review shows what Google Admin already
// holds for a serial it knows, with the choices pre-filled. The review says new students appear after the nightly copy.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const NES_KID = 'asutil39@nssk12.org';
const SUSPENDED = 'efittipaldi31@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const csv = (...lines) => lines.join('\n');

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.spares = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare' && !d.person).map((d) => d.serial);
  app.pa = (text, choices) => app.call('previewImport', text, 'assignments', choices || {}).value;
  app.pd = (text, choices) => app.call('previewImport', text, 'devices', choices || {}).value;
  return app;
}

// --- device assignments -----------------------------------------------------------------------

test('an assignments row giving an NPS device to an NES student asks "move the device?" and blocks until answered', () => {
  const app = fresh();
  const text = csv('Action,Serial,Email,ID,Name,Grade', ',' + app.spares[0] + ',' + NES_KID + ',,,');
  const p = app.pa(text);
  assert.strictEqual(p.rows[0].status, 'problem');
  const a = p.rows[0].asks[0];
  assert.strictEqual(a.kind, 'schoolDiffers');
  assert.deepStrictEqual([a.from, a.to], ['NPS', 'NES']);
  assert.strictEqual(p.blocking, 1);
});

test('"Move it" runs as one transaction that assigns and moves; "Keep it" assigns without moving; one Undo takes either back (rule 17)', () => {
  const app = fresh();
  const text = csv('Action,Serial,Email,ID,Name,Grade', ',' + app.spares[0] + ',' + NES_KID + ',,,');
  const move = { 2: { ok: { move: true } } };
  const p = app.pa(text, move);
  assert.strictEqual(p.blocking, 0, JSON.stringify(p.rows[0].asks));
  const r = app.call('runImport', text, 'assignments', move).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev(app.spares[0]).school, app.dev(app.spares[0]).person], ['NES', NES_KID]);
  assert.strictEqual(app.call('undoTransaction', r.txId).value.ok, true);
  assert.deepStrictEqual([app.dev(app.spares[0]).school, app.dev(app.spares[0]).person, app.dev(app.spares[0]).role], ['NPS', '', 'spare']);
  const keep = { 2: { ok: { school: true } } };
  const r2 = app.call('runImport', text, 'assignments', keep).value;
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  assert.deepStrictEqual([app.dev(app.spares[0]).school, app.dev(app.spares[0]).person], ['NPS', NES_KID]);
});

test('an assignments row for a student at the same school, or for staff, asks nothing about the school', () => {
  const app = fresh();
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
  const staff = app.rows('People').find((p) => p.role === 'staff' && p.school === 'NHS');
  const p = app.pa(csv('Action,Serial,Email,ID,Name,Grade', ',' + app.spares[0] + ',' + kid.email + ',,,', 'add,' + app.spares[1] + ',' + staff.email + ',,,'));
  p.rows.forEach((r) => assert.ok(!r.asks.some((a) => a.kind === 'schoolDiffers'), r.line + ' asked about the school'));
});

test('the assignments questions are all one list: suspended, school and personal can all be open on one row', () => {
  const app = fresh();
  const S = app.ctx.Store;
  const kid = S.read('People').find((p) => p.email === NES_KID);
  S.commit({ updates: [{ tab: 'People', row: kid._row, record: Object.assign({}, kid, { suspended: 'yes' }) }] });
  const loaner = app.rows('Devices').find((d) => d.school === 'NPS' && /loaner/.test(d.role) && !d.person);
  const p = app.pa(csv('Action,Serial,Email,ID,Name,Grade', ',' + loaner.serial + ',' + NES_KID + ',,,'));
  const keys = (q) => q.rows[0].asks.map((a) => a.key || a.kind).sort();
  assert.deepStrictEqual(keys(p), ['suspended'], 'the user stage comes first');
  const q = app.pa(csv('Action,Serial,Email,ID,Name,Grade', ',' + loaner.serial + ',' + NES_KID + ',,,'), { 2: { ok: { suspended: true } } });
  assert.deepStrictEqual(keys(q), ['personal', 'schoolDiffers'], 'then the device stage asks the school and the personal question together');
});

test('a deleted device in an assignments file still stays deleted unless ticked (rules 7, 8), whatever else is answered', () => {
  const app = fresh();
  assert.strictEqual(app.call('deleteDevice', app.spares[0], 'lost: gone', {}).value.ok, true);
  const text = csv('Action,Serial,Email,ID,Name,Grade', ',' + app.spares[0] + ',' + NES_KID + ',,,');
  const p = app.pa(text, { 2: { ok: { move: true, suspended: true, personal: true } } });
  assert.strictEqual(p.rows[0].status, 'deleted');
  assert.ok(!app.dev(app.spares[0]));
});

// --- Devices import ------------------------------------------------------------------------------

const HEAD = 'Service Tag,Model,School,Role,Room,Warranty End,Email';

test('a Devices import row with an email asks about a suspended account and about a student at another school', () => {
  const app = fresh();
  const p = app.pd(csv(HEAD,
    'T69IMP01,Dell 3120,NPS,,,,' + SUSPENDED,
    'T69IMP02,Dell 3120,NPS,,,,' + NES_KID,
    'T69IMP03,Dell 3120,NES,,,,' + NES_KID));
  const kinds = (r) => r.asks.map((a) => a.key || a.kind);
  assert.deepStrictEqual(kinds(p.rows[0]), ['suspended']);
  assert.deepStrictEqual(kinds(p.rows[1]), ['schoolDiffers']);
  assert.strictEqual(p.rows[1].asks[0].to, 'NES');
  assert.deepStrictEqual(kinds(p.rows[2]), [], 'same school: no question');
  assert.strictEqual(p.blocking, 2);
});

test('answering them lets the Devices import run: "Move it" adds the device at the student\'s school', () => {
  const app = fresh();
  const text = csv(HEAD, 'T69IMP01,Dell 3120,NPS,,,,' + SUSPENDED, 'T69IMP02,Dell 3120,NPS,,,,' + NES_KID);
  const choices = { 2: { ok: { suspended: true } }, 3: { ok: { move: true } } };
  const p = app.pd(text, choices);
  assert.strictEqual(p.blocking, 0, JSON.stringify(p.rows.map((r) => r.asks)));
  const r = app.call('runImport', text, 'devices', choices).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev('T69IMP01').person, app.dev('T69IMP01').school], [SUSPENDED, 'NPS']);
  assert.deepStrictEqual([app.dev('T69IMP02').person, app.dev('T69IMP02').school], [NES_KID, 'NES']);
  assert.strictEqual(app.call('undoTransaction', r.txId).value.ok, true);
  assert.ok(!app.dev('T69IMP01') && !app.dev('T69IMP02'), 'one Undo takes both out');
});

test('a Devices row for a user not in People is still a problem, and a former user cannot be picked (rule 5)', () => {
  const app = fresh();
  const p = app.pd(csv(HEAD, 'T69IMP01,Dell 3120,NPS,,,,nobody@nssk12.org'), { 2: { person: 'nobody@nssk12.org', ok: { suspended: true, move: true } } });
  assert.strictEqual(p.rows[0].status, 'problem');
  assert.strictEqual(p.rows[0].asks[0].kind, 'user');
});

test('a Devices row for a serial in Deleted devices stays deleted, whatever else is answered (rules 7, 8)', () => {
  const app = fresh();
  assert.strictEqual(app.call('deleteDevice', app.spares[0], 'lost: gone', {}).value.ok, true);
  const p = app.pd(csv(HEAD, app.spares[0] + ',Dell 3120,NPS,,,,' + NES_KID), { 2: { ok: { suspended: true, move: true } } });
  assert.strictEqual(p.rows[0].status, 'deleted');
});

// --- what Google already holds, on the Devices review row ----------------------------------------------

test('a Devices row for a serial Google Admin knows shows its user, Asset ID and OU, and pre-fills the role from them when the file has none', () => {
  const app = fresh();
  const g = app.ctx.Services.gadmin();
  g.patchDevice('FXJ4NP1', { annotatedUser: 'mchilton33@nssk12.org', annotatedAssetId: 'Z9' });
  runCopies(app, ['gadminDevices']);
  const a = app.pd(csv('Service Tag,Model,School,Role,Room,Warranty End,Email', 'FXJ4NP1,Chromebook,NPS,,,,')).rows[0];
  g.patchDevice('FXJ4NP1', { annotatedAssetId: 'S31', annotatedUser: '' });
  runCopies(app, ['gadminDevices']);
  const b = app.pd(csv('Service Tag,Model,School,Role,Room,Warranty End,Email', 'FXJ4NP1,Chromebook,NPS,,,,')).rows[0];
  assert.deepStrictEqual(plain(a.google), { user: 'mchilton33@nssk12.org', userName: 'Max Chilton', assetId: 'Z9', orgUnit: a.google.orgUnit, location: a.google.location, suggest: { kind: 'assigned', person: 'mchilton33@nssk12.org' } });
  assert.strictEqual(a.status, 'new');
  assert.strictEqual(a.email, 'mchilton33@nssk12.org', 'pre-filled from Google');
  assert.strictEqual(a.role, 'assigned');
  assert.ok(a.text.includes('Google Admin'));
  assert.strictEqual(b.google.suggest.kind, 'numbered');
  assert.strictEqual(b.role, 'lab station');
  assert.strictEqual(b.number, 'S31');
});

test('values in the file win over Google\'s, and the preview writes nothing to Google Admin', () => {
  const app = fresh();
  const g = app.ctx.Services.gadmin();
  g.patchDevice('FXJ4NP1', { annotatedUser: 'mchilton33@nssk12.org', annotatedAssetId: 'Z9' });
  runCopies(app, ['gadminDevices']);
  const live = JSON.stringify(g.getDevice('FXJ4NP1'));
  const p = app.pd(csv(HEAD, 'FXJ4NP1,Chromebook,NPS,spare,,,'));
  assert.strictEqual(p.rows[0].role, 'spare');
  assert.strictEqual(p.rows[0].email, '');
  assert.ok(p.rows[0].google, 'Google\'s values are still shown');
  assert.strictEqual(JSON.stringify(g.getDevice('FXJ4NP1')), live, 'a preview writes nothing');
});

test('the import review tells the technician that new students appear after the nightly copy', () => {
  const app = fresh();
  const p = app.pa(csv('Action,Serial,Email,ID,Name,Grade', ',' + app.spares[0] + ',newkid40@nssk12.org,,,'));
  assert.match(p.rows[0].asks[0].text, /No user newkid40@nssk12\.org in the user list/);
  assert.match(p.usersNote, /new students appear after the nightly copy/i);
  assert.match(app.pd(csv(HEAD, 'T69IMP09,Dell,NPS,,,,newkid40@nssk12.org')).usersNote, /nightly copy/i);
});
