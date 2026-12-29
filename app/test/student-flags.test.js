// T85, ADR-0005 rule 94: a flag (OOD to start) an admin lists and a technician puts on a student, with a one-line note.
// It changes no Audit check; every change is logged and can be undone; the note is scrubbed in AI-safe files.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh(as) { return makeApp({ as: as || TECH }); }
// Students at NPS with no flag, the first with a device in their name.
function students(app) {
  const flagged = new Set(app.rows('Person_Flags').map((r) => r.person));
  const kids = app.rows('People').filter((p) => p.role === 'student' && p.school === 'NPS' && !flagged.has(p.email));
  const held = new Set(app.rows('Devices').map((d) => d.person));
  return { withDevice: kids.find((p) => held.has(p.email)), plain: kids.filter((p) => !held.has(p.email)) };
}
const nameOf = (p) => (p.firstName + ' ' + p.lastName).trim();

test('Person_Flags is a tab and setup adds it to a copy made before it existed', () => {
  const app = fresh();
  const tabs = Object.keys(app.ctx.Schema.tabs);
  assert.ok(tabs.indexOf('Person_Flags') >= 0);
  assert.deepStrictEqual(plain(app.ctx.Schema.tabs.Person_Flags), ['Person', 'Flag', 'Note', 'Set_By', 'Set_At']);
  const book = app.gas.book;
  assert.ok(book.getSheetByName('Person_Flags'));
  book.sheets = book.sheets.filter((x) => x.name !== 'Person_Flags');
  // A copy without the tab still reads (no flags), and the page shows an empty list of flags.
  assert.deepStrictEqual(plain(app.ctx.Flags.rows()), []);
  app.gas.state.active = app.gas.state.owner;
  const r = app.call('setupSheet');
  assert.ok(r.value || !r.error, r.error);
  assert.deepStrictEqual(plain(book.getSheetByName('Person_Flags').rows[0]), plain(app.ctx.Schema.tabs.Person_Flags));
});

test('the flag list starts as OOD alone; an admin edits it in District, and nonsense is refused', () => {
  const app = fresh(ADMIN);
  assert.deepStrictEqual(plain(app.ctx.Flags.list()), ['OOD']);
  assert.strictEqual(app.call('districtState').value.fields.find((f) => f.key === 'flags').value, 'OOD');
  const st = app.call('saveDistrict', { flags: ' OOD ,  Trial; ood\nShort-term ' }).value;
  assert.strictEqual(st.fields.find((f) => f.key === 'flags').value, 'OOD, Trial, Short-term', 'trimmed, split on commas, semicolons and lines; no duplicate');
  assert.deepStrictEqual(plain(app.ctx.Flags.list()), ['OOD', 'Trial', 'Short-term']);
  assert.match(app.call('saveDistrict', { flags: 'a|b' }).error, /flag/i);
  assert.match(app.call('saveDistrict', { flags: 'x'.repeat(40) }).error, /flag/i);
  assert.match(app.call('saveDistrict', { flags: Array.from({ length: 20 }, (_, i) => 'F' + i).join(',') }).error, /flag/i);
  assert.strictEqual(app.call('saveDistrict', { flags: '' }).value.fields.find((f) => f.key === 'flags').value, '', 'an admin may empty the list');
  assert.deepStrictEqual(plain(app.ctx.Flags.list()), []);
  assert.match(app.as(TECH).call('saveDistrict', { flags: 'OOD' }).error, /admin/i);
});

test('any technician sets a flag with a one-line note; one row per student and flag; the person page and the lists show it', () => {
  const app = fresh();
  const kid = students(app).plain[0];
  const r = app.call('setFlag', kid.email, 'ood', '  tuition paid by the home district  ').value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.message, 'OOD flag set.');
  const rows = app.rows('Person_Flags').filter((x) => x.person === kid.email);
  assert.deepStrictEqual(plain(rows.map((x) => [x.flag, x.note, x.setBy])), [['OOD', 'tuition paid by the home district', TECH]]);
  assert.ok(rows[0].setAt);
  // setting it again changes the note on the same row
  assert.strictEqual(app.call('setFlag', kid.email, 'OOD', 'new note').value.message, 'Note saved.');
  assert.deepStrictEqual(plain(app.rows('Person_Flags').filter((x) => x.person === kid.email).map((x) => x.note)), ['new note']);
  assert.strictEqual(app.call('setFlag', kid.email, 'OOD', 'new note').value.message, 'Nothing changed.');
  // the page
  const page = app.call('personPage', kid.email).value;
  assert.deepStrictEqual(plain(page.flags.items.map((i) => [i.flag, i.note, i.setByName, i.inList])), [['OOD', 'new note', 'Andrea Stella', true]]);
  assert.deepStrictEqual(plain(page.flags.available), []);
  assert.strictEqual(page.flags.noteMax, 200);
  const list = app.call('searchList', 'NPS').value;
  assert.deepStrictEqual(plain(list.flagList), ['OOD']);
  assert.deepStrictEqual(plain(list.people.find((p) => p.email === kid.email).flags), ['OOD']);
  assert.ok(list.people.filter((p) => p.email !== kid.email).every((p) => !p.flags));
  // and a device in their name carries the chip's data too
  const kid2 = students(app).withDevice;
  app.call('setFlag', kid2.email, 'OOD', '');
  const dev = app.call('searchList', 'NPS').value.devices.find((d) => d.person === kid2.email);
  assert.deepStrictEqual(plain(dev.flags), ['OOD']);
});

test('a flag is refused for staff, for a name not in the list, for a note over 200 characters and for someone not in the user list', () => {
  const app = fresh();
  const kid = students(app).plain[0];
  const staff = app.rows('People').find((p) => p.role === 'staff');
  assert.match(app.call('setFlag', staff.email, 'OOD', '').error, /students/);
  assert.match(app.call('setFlag', kid.email, 'Nope', '').error, /not in the list/);
  assert.match(app.call('setFlag', kid.email, 'OOD', 'x'.repeat(201)).error, /up to 200 characters/);
  assert.ok(app.call('setFlag', kid.email, 'OOD', 'x'.repeat(200)).value.ok);
  assert.match(app.call('setFlag', 'nobody@nssk12.org', 'OOD', '').error, /No such user/);
  assert.match(app.as('chorner@nssk12.org').call('setFlag', kid.email, 'OOD', '').error, /Not signed in as a tech/);
  // a note is one line: control characters and runs of spaces collapse
  app.as(TECH).call('setFlag', kid.email, 'OOD', 'a\n\tb   c');
  assert.strictEqual(app.rows('Person_Flags').find((x) => x.person === kid.email).note, 'a b c');
});

test('clearing a flag removes its row; a flag the admin took out of the list can be cleared but not set again', () => {
  const app = fresh();
  const kid = students(app).plain[0];
  app.call('setFlag', kid.email, 'OOD', 'n');
  app.as(ADMIN).call('saveDistrict', { flags: 'Trial' });
  app.as(TECH);
  const page = app.call('personPage', kid.email).value;
  assert.deepStrictEqual(plain(page.flags.items.map((i) => [i.flag, i.inList])), [['OOD', false]], 'kept, marked as no longer in the list');
  assert.deepStrictEqual(plain(page.flags.available), ['Trial']);
  assert.match(app.call('setFlag', students(app).plain[0].email, 'OOD', '').error, /not in the list/);
  assert.ok(app.call('setFlag', kid.email, 'OOD', 'still editable').value.ok, 'its note may still be edited');
  assert.strictEqual(app.call('clearFlag', kid.email, 'OOD').value.message, 'OOD flag cleared.');
  assert.deepStrictEqual(app.rows('Person_Flags').filter((x) => x.person === kid.email), []);
  assert.strictEqual(app.call('clearFlag', kid.email, 'OOD').value.message, 'Nothing changed.');
});

test('every flag change is a logged transaction with an Undo: set, note and clear each go back; a later change is kept', () => {
  const app = fresh();
  const kid = students(app).plain[0];
  const flagsOf = () => plain(app.rows('Person_Flags').filter((x) => x.person === kid.email).map((x) => [x.flag, x.note]));
  const set = app.call('setFlag', kid.email, 'OOD', 'first').value;
  const log = app.rows('Log').filter((r) => r.txId === set.txId);
  assert.deepStrictEqual(plain(log.map((r) => [r.action, r.person, r.system, r.field, r['new']])),
    [['Set flag', kid.email, 'Record', 'flag', 'OOD'], ['Set flag', kid.email, 'Record', 'flag note (OOD)', 'first']]);
  // Undo of a set: the flag goes
  let pre = app.call('undoPreview', set.txId).value;
  assert.deepStrictEqual(plain([pre.devices, pre.blocked, pre.records.length]), [[], '', 1]);
  assert.match(pre.records[0].text, /OOD/);
  const u1 = app.call('undoTransaction', set.txId, '').value;
  assert.strictEqual(u1.ok, true);
  assert.deepStrictEqual(flagsOf(), []);
  assert.strictEqual(app.rows('Log').find((r) => r.txId === u1.txId).action, 'Undo Set flag');
  // Undo of an Undo puts it back, note included
  assert.strictEqual(app.call('undoTransaction', u1.txId, '').value.ok, true);
  assert.deepStrictEqual(flagsOf(), [['OOD', 'first']]);
  // Undo of a note edit
  const edit = app.call('setFlag', kid.email, 'OOD', 'second').value;
  assert.deepStrictEqual(plain(app.rows('Log').filter((r) => r.txId === edit.txId).map((r) => [r.action, r.field, r.old, r['new']])), [['Flag note', 'flag note (OOD)', 'first', 'second']]);
  assert.strictEqual(app.call('undoTransaction', edit.txId, '').value.ok, true);
  assert.deepStrictEqual(flagsOf(), [['OOD', 'first']]);
  // Undo of a clear brings the flag back with its note
  const clr = app.call('clearFlag', kid.email, 'OOD').value;
  assert.deepStrictEqual(flagsOf(), []);
  assert.strictEqual(app.call('undoTransaction', clr.txId, '').value.ok, true);
  assert.deepStrictEqual(flagsOf(), [['OOD', 'first']]);
  // A change made since stays: undoing the first set after the note was edited again leaves the new note and says so
  const e2 = app.call('setFlag', kid.email, 'OOD', 'third').value;
  const old = app.call('undoPreview', set.txId).value;
  assert.strictEqual(old.records.length, 0, 'nothing of the first set can go back');
  assert.ok(old.skippedRecords.length >= 1 && /changed since/i.test(old.skippedRecords[0].text), JSON.stringify(old.skippedRecords));
  const refused = app.call('undoTransaction', set.txId, '').value;
  assert.strictEqual(refused.ok, false);
  assert.match(refused.message, /Nothing to undo/);
  assert.deepStrictEqual(flagsOf(), [['OOD', 'third']]);
  assert.ok(e2.txId);
});

test('Undo of a flag change works for a technician who did not make it, and offers a Log Undo (no Setting row)', () => {
  const app = fresh();
  const kid = students(app).plain[0];
  const set = app.call('setFlag', kid.email, 'OOD', 'x').value;
  const row = app.call('logList', 50, 'Set flag').value.rows.find((r) => r.txId === set.txId);
  assert.ok(row, 'the Log lists it');
  assert.strictEqual(app.as(ADMIN).call('undoTransaction', set.txId, '').value.ok, true);
});

test('the flag note is only its shape in the AI-safe export; the full export keeps it; the person is hashed', () => {
  const app = fresh(ADMIN);
  const kid = students(app).plain[0];
  const other = students(app).plain[1];
  app.call('setFlag', kid.email, 'OOD', 'cousin of ' + nameOf(other) + ', number ' + other.secondId + ' (' + other.email + ')');
  const full = app.call('exportTable', 'Person_Flags', 'full').value;
  assert.ok(full.csv.indexOf(nameOf(other)) >= 0 && full.csv.indexOf(kid.email) >= 0, 'the full file keeps names');
  const ai = app.call('exportTable', 'Person_Flags', 'ai').value;
  [nameOf(other), other.secondId, other.email, other.lastName, kid.email, ADMIN].forEach((v) => assert.ok(ai.csv.indexOf(v) < 0, 'the AI-safe file holds ' + v.slice(0, 3) + '…'));
  assert.match(ai.csv.split(/\r?\n/)[0], /Person hash/);
  assert.ok(ai.csv.indexOf('cousin') < 0 && /<text, (up to 20|21 to 80|over 80) chars>/.test(ai.csv), 'no word of the note stays, only its shape');
  // People's own export carries the Note column of a student too, scrubbed the same way
  assert.ok(app.call('exportTable', 'People', 'ai').value.csv.split(/\r?\n/)[0].split(',').indexOf('Note') >= 0);
  // the AI-safe Log export holds the flag's note scrubbed
  const log = app.call('exportLog', 'ai', 'download').value;
  assert.ok(log.csv.indexOf(other.email) < 0 && log.csv.indexOf(nameOf(other)) < 0);
});

test('a flag changes no Audit finding: the same findings with and without it, only the filter data differs', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(TECH);
  const before = app.call('auditList', '').value;
  const owner = students(app).withDevice;
  app.call('setFlag', owner.email, 'OOD', 'x');
  const after = app.call('auditList', '').value;
  assert.deepStrictEqual(plain(after.findings), plain(before.findings));
  assert.deepStrictEqual(plain(before.personFlags || {}), plain(Object.fromEntries(Object.entries(before.personFlags || {}))));
  assert.deepStrictEqual(plain(after.flagList), ['OOD']);
  // the people in findings who carry a flag are listed so the page can filter
  const named = Object.keys(after.personFlags);
  assert.ok(named.every((e) => after.personFlags[e].indexOf('OOD') >= 0));
});

test('the first People copy seeds OOD from IIQ once; later copies leave the flags alone; the copy reports it', () => {
  const app = makeApp({ as: ADMIN });
  assert.deepStrictEqual(app.rows('Person_Flags'), []);
  runCopies(app, ['people']);
  const flags = app.rows('Person_Flags');
  assert.ok(flags.length >= 5, 'the F1 IIQ users at an out-of-district school are flagged: ' + flags.length);
  assert.ok(flags.every((f) => f.flag === 'OOD' && f.note === '' && /^IIQ/.test(f.setBy) && f.setAt));
  const byEmail = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  assert.ok(flags.every((f) => byEmail[f.person] && byEmail[f.person].role === 'student'));
  const pc = app.call('status').value.copies.find((c) => c.name === 'people');
  assert.match(pc.flagSeed, /OOD/);
  // clear one, run again: it is not put back, and nothing is added
  const gone = flags[0];
  app.call('clearFlag', gone.person, 'OOD');
  runCopies(app, ['people']);
  const again = app.rows('Person_Flags');
  assert.strictEqual(again.length, flags.length - 1);
  assert.ok(!again.some((f) => f.person === gone.person));
});

test('with no OOD in the list the seed sets nothing and says why', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveDistrict', { flags: 'Trial' });
  runCopies(app, ['people']);
  assert.deepStrictEqual(app.rows('Person_Flags'), []);
  assert.match(app.call('status').value.copies.find((c) => c.name === 'people').flagSeed, /no OOD/i);
});
