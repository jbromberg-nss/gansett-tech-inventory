// T64: every Audit finding with devices carries one chip per device (model, serial, assigned user, apparent
// "used by" user, last active) and evidence lines; the finding text and fix buttons use the demo's wording.
// The page draws them (Index.html, checked by the browser self-test); here is what the server sends.
'use strict';

const assert = require('assert');
const { makeApp, runCopies, playNights } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';

function audited(nights) {
  const app = runCopies(makeApp({ as: ADMIN }));
  if (nights) playNights(app, nights);
  app.as(TECH);
  return app;
}
const find = (a, id) => a.findings.find((f) => f.id === id);
const chipOf = (f, serial) => f.chips.find((c) => c.serial === serial);
const plain = (x) => JSON.parse(JSON.stringify(x)); // the Apps Script context has its own Object
const row = (c, label) => (c.rows.find((r) => r[0] === label) || [])[1];

test('useCounts: per device, who signed in on how many of its last active days (the apparent user\'s window, technicians left out)', () => {
  const A = makeApp({ seed: false }).ctx.Audit;
  const u = (serial, date, user) => ({ serial, date, user, minutes: '60' });
  const usage = [u('S1', '2026-12-10', 'a@x'), u('S1', '2026-12-09', 'a@x'), u('S1', '2026-12-08', 'b@x'), u('S1', '2026-12-07', 'tech@x'),
    u('S1', '2026-10-01', 'b@x'), u('S2', '2026-12-10', 'b@x')];
  const out = plain(A.useCounts(usage, '2026-12-11', { 'tech@x': { email: 'tech@x' } }));
  assert.deepStrictEqual(out.S1, { total: 3, by: { 'a@x': 2, 'b@x': 1 } }, 'the October day is outside three weeks; the tech counts for nothing');
  assert.deepStrictEqual(out.S2, { total: 1, by: { 'b@x': 1 } });
  assert.strictEqual(out.S3, undefined);
  // The apparent user is the top of the same counts (it did before; it must still).
  assert.deepStrictEqual(plain(A.apparent(usage, '2026-12-11', 2, { 'tech@x': {} }).S1), { user: 'a@x', days: 2, of: 3 });
});

test('simple swap: the demo\'s wording, two chips with an amber "used by", one evidence line per device', () => {
  const a = audited(7).call('auditList', 'NPS').value;
  const f = find(a, 'swap:FXNZSUU+FXXHMEV');
  assert.strictEqual(f.text, 'Simple swap: Bill Vukovich and Nikita Mazepin use each other’s Chromebooks.');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Swap both to their apparent users']);
  assert.deepStrictEqual(f.chips.map((c) => c.serial), ['FXNZSUU', 'FXXHMEV']);
  assert.strictEqual(f.link, '⇄');
  const c = chipOf(f, 'FXNZSUU');
  assert.strictEqual(c.model, 'Dell Chromebook 11 C1126M');
  assert.strictEqual(c.assigned, 'Bill Vukovich (7th)');
  assert.strictEqual(c.usedBy, 'Nikita Mazepin (7th)');
  assert.strictEqual(c.differs, true);
  assert.match(c.lastActive, /^\d{4}-\d\d-\d\dT\d\d:\d\d/, 'the device synced on its last active day, so a time is known');
  assert.strictEqual(c.dead, false);
  assert.strictEqual(f.evidence.length, 2);
  assert.match(f.evidence[0], /^Nikita Mazepin used FXNZSUU on \d+ of its last \d+ active days; Bill Vukovich on 0\.$/);
  assert.match(f.evidence[1], /^Bill Vukovich used FXXHMEV on \d+ of its last \d+ active days; Nikita Mazepin on 0\.$/);
  assert.match(f.facts, /^Google Admin: last active /, 'the grey line 2 stays');
});

test('triangle swap: three chips in the order they pass the devices on, an arrow between them', () => {
  const a = audited(7).call('auditList', 'NPS').value;
  const f = find(a, 'swap:FX1ZCTA+FXGJM4B+FXJPRD6');
  assert.strictEqual(f.text, 'Triangle swap: Lance Stroll, Alan Jones and Gabriel Bortoleto use each other’s Chromebooks in a ring.');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Swap all three to their apparent users']);
  assert.strictEqual(f.chips.length, 3);
  assert.strictEqual(f.link, '→');
  // Each device's apparent user owns the next chip's device.
  f.chips.forEach((c, i) => {
    const next = f.chips[(i + 1) % 3];
    assert.strictEqual(c.usedBy.split(' (')[0], next.assigned.split(' (')[0], c.serial + ' goes to ' + next.assigned);
    assert.strictEqual(c.differs, true);
  });
  assert.strictEqual(f.evidence.length, 3);
});

test('wrong device: "A has B\'s Chromebook", the used device first then their own, with how long their own sat idle', () => {
  const a = audited(7).call('auditList', 'NPS').value;
  const f = find(a, 'wrong:hkovalainen31@nssk12.org');
  assert.strictEqual(f.text, 'Heikki Kovalainen has Jacky Ickx’s Chromebook (part of a 4-way swap).');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Assign FX58QQB to Heikki, its apparent user (FXG7W0Y becomes a spare)']);
  assert.deepStrictEqual(f.chips.map((c) => c.serial), ['FX58QQB', 'FXG7W0Y']);
  assert.strictEqual(f.link, '');
  assert.strictEqual(chipOf(f, 'FX58QQB').usedBy, 'Heikki Kovalainen (8th)');
  assert.match(f.evidence[0], /^Heikki Kovalainen used FX58QQB on \d+ of its last \d+ active days; Jacky Ickx on 0\.$/);
  assert.match(f.evidence[1], /^Their own FXG7W0Y was last active \d{4}-\d\d-\d\d\.$/);
  const alone = find(a, 'wrong:mchilton33@nssk12.org');
  assert.deepStrictEqual(alone.chips.map((c) => c.serial), ['FXBZV88']);
  assert.ok(alone.evidence.some((l) => /^They have no device of their own\.$/.test(l)));
  assert.deepStrictEqual(alone.fixes.map((x) => x.label), ['Assign FXBZV88 to Max, its apparent user']);
});

test('lost device: the disabled one and the spare, the disabled one marked lost', () => {
  const a = audited(7).call('auditList', '').value;
  const f = find(a, 'lost:FXEG1TH');
  assert.strictEqual(f.text, 'Paul Aron’s Chromebook FXEG1TH is disabled (lost); they use spare FXCDBVT.');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Give Paul spare FXCDBVT and delete lost FXEG1TH', 'Delete lost FXEG1TH']);
  assert.deepStrictEqual(f.chips.map((c) => c.serial), ['FXEG1TH', 'FXCDBVT']);
  assert.strictEqual(f.link, '→');
  const lost = chipOf(f, 'FXEG1TH');
  assert.strictEqual(lost.dead, true);
  assert.strictEqual(row(lost, 'Status'), 'Disabled (lost)');
  assert.strictEqual(chipOf(f, 'FXCDBVT').assigned, 'Spare');
  assert.strictEqual(chipOf(f, 'FXCDBVT').differs, false, 'a spare is never amber');
  assert.strictEqual(chipOf(f, 'FXCDBVT').usedBy, 'Paul Aron (11th)');
});

test('wrong OU: the OU row on the chip and the grade and class year as evidence', () => {
  const a = audited(7).call('auditList', 'NPS').value;
  const f = find(a, 'ou:FXHRBRU');
  assert.strictEqual(f.text, 'FXHRBRU is in the wrong OU for Gaston Mazzacane.');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Move to Gaston’s grade OU (NPS/Students/2034)']);
  assert.deepStrictEqual(f.evidence, ['Gaston Mazzacane is in 5th grade, class of 2034; the class-year OU is NPS/Students/2034.']);
  assert.strictEqual(row(f.chips[0], 'OU'), 'NPS/Students/2033');
  assert.strictEqual(f.chips[0].differs, false, 'the assigned user is the one using it');
});

test('suspended account, device missing from the record, no device', () => {
  const a = audited(7).call('auditList', '').value;
  const leaver = find(a, 'leaver:FXEVCMB');
  assert.strictEqual(leaver.text, 'FXEVCMB is assigned to Emerson Fittipaldi, whose Google account is suspended.');
  assert.strictEqual(row(leaver.chips[0], 'Account'), 'Suspended');
  assert.strictEqual(leaver.chips[0].dead, true);
  assert.match(leaver.evidence[0], /^The account is suspended in Google Admin\. FXEVCMB was last active 2026-11-17\.$/);

  const miss = find(a, 'missing:FXJ4NP1');
  assert.strictEqual(miss.text, 'FXJ4NP1 is in Google Admin but not in the record.');
  assert.strictEqual(miss.chips[0].assigned, 'Not in the record');
  assert.strictEqual(miss.chips[0].usedBy, '');
  assert.strictEqual(row(miss.chips[0], 'OU'), 'NPS/Students/2032');
  assert.deepStrictEqual(miss.evidence, ['No one has signed in to it.']);

  const lib = find(a, 'nodevice:npiquetjr33@nssk12.org');
  assert.deepStrictEqual(lib.fixes.map((x) => x.label), ['Give FXNKZQY to Nelson Piquet Jr.', 'Assign another…']);
  assert.deepStrictEqual(lib.chips.map((c) => c.serial), ['FXNKZQY']);
  assert.strictEqual(lib.chips[0].assigned, 'Library loaner L12');
  assert.strictEqual(lib.chips[0].usedBy, 'Nelson Piquet Jr. (6th)', 'a loaner shows its latest user');
  assert.strictEqual(lib.chips[0].differs, false);
  assert.match(lib.evidence[0], /^Signed in on \d+ of the last 45 days; the latest was on \d{4}-\d\d-\d\d, on FXNKZQY\.$/);
  const other = find(a, 'nodevice:mchilton33@nssk12.org');
  assert.strictEqual(other.fixes[0].label, 'Assign…', 'with nothing to give, the first button is plain Assign…');
});

test('a spare that is not a Chromebook but is in PDQ: a Windows chip from PDQ (name, model, last seen)', () => {
  const a = audited().call('auditList', '').value;
  const f = find(a, 'spareInPdq:FXCYELF');
  const c = f.chips[0];
  assert.strictEqual(c.assigned, 'Spare');
  assert.strictEqual(row(c, 'PDQ name'), 'NPS7440-SPARE1');
  assert.match(c.model, /^Latitude|^Dell/);
  assert.match(c.lastActive, /^2026-12-04T/, 'PDQ gives a time');
  assert.strictEqual(c.usedBy, '', 'no one is named for the last user');
});

test('lists keep their chips off; a finding names at most six devices; chips only ever show devices the finding is about', () => {
  const a = audited(7).call('auditList', '').value;
  const lists = a.findings.filter((f) => ['annotate', 'aue', 'noAue', 'batchSchool', 'unnumbered'].includes(f.check));
  assert.ok(lists.length, 'the fixtures have list findings');
  lists.forEach((f) => assert.deepStrictEqual(f.chips, [], f.id));
  a.findings.forEach((f) => {
    assert.ok(Array.isArray(f.chips) && Array.isArray(f.evidence) && typeof f.link === 'string', f.id);
    assert.ok(f.chips.length <= 6, f.id);
    const named = new Set([f.serial].concat(f.devices || [], ...f.fixes.map((x) => x.serials || []), f.chipSerials || []));
    // (a "no device" finding shows the device the student uses most, which only its facts line names)
    if (f.check !== 'nodevice') f.chips.forEach((c) => assert.ok(named.has(c.serial), f.id + ' shows ' + c.serial));
  });
  assert.ok(a.findings.filter((f) => f.chips.length).length > 20, 'most findings have a device');
  assert.ok(!a.findings.some((f) => f.check === 'copyOld' && f.chips.length));
});

test('a deleted device or a device nobody reports still gets a chip; an idle assigned device says how long', () => {
  const app = audited(7);
  const a = app.call('auditList', '').value;
  assert.match(find(a, 'idle:FXZH8YK').chips[0].idle, /^\d+ weekdays idle$/);
  assert.strictEqual(find(a, 'idle:FXN51LR').chips[0].lastActive, '', 'no active day at all: nothing to date, and no "idle" tag');
  assert.strictEqual(find(a, 'idle:FXN51LR').chips[0].idle, '');
  const only = a.findings.find((f) => f.check === 'recordOnly');
  if (only) assert.strictEqual(only.chips[0].lastActive, '', 'nothing reports it: none recorded');
});

test('the Search list and the Audit marks do not change with chips', () => {
  const a = audited(7).call('auditList', 'NPS').value;
  assert.ok(a.marks.FXXHMEV && a.marks.FXNZSUU, 'a swap still marks both devices');
  assert.ok(!(a.marks.FXG7W0Y || []).includes('wrong:hkovalainen31@nssk12.org'), 'the chip for a wrong-device finding\'s own device adds no mark');
});
