// Room lists (Rooms.js) and ADR-0005 rule 24: a person may type a teacher's name into a room, so an AI-safe file keeps a room only when it is on
// its school's list AND reads as a room code; every other room shows only its shape. This covers the Devices table, the wide Log file and the
// problem report.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const fresh = () => makeApp({ as: ADMIN });
const labs = (app, school) => app.rows('Devices').filter((d) => d.school === school && d.role === 'lab station').map((d) => d.serial);

// A CSV with quoted cells (a shape such as "<text 16 chars: 14 letters, 1 space>" has commas inside).
function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const col = (rows, name) => rows[0].indexOf(name);

test('the Devices file keeps a room that is on its school list and looks like a code, and shapes any other', () => {
  const app = fresh();
  const s = labs(app, 'NPS');
  const typed = ['Room 204', 'Mr Hamilton back', 'Library', 'Room 888', 'Smith 12'];
  typed.forEach((room, i) => assert.ok(app.call('editDevice', s[i], { room }).value.ok));
  app.call('saveRooms', 'NPS', { add: ['Room 204', 'Library', 'Mr Hamilton back', 'Smith 12'] });
  const f = app.call('exportTable', 'Devices', 'ai', 'download').value;
  const rows = csvRows(f.csv);
  const room = col(rows, 'Room'), serial = col(rows, 'Serial');
  const byS = Object.fromEntries(rows.slice(1).map((r) => [r[serial], r[room]]));
  assert.strictEqual(byS[s[0]], 'Room 204', 'on the list and a code');
  assert.ok(/^<text/.test(byS[s[1]]) || /^</.test(byS[s[1]]), 'on the list but words: only the shape: ' + byS[s[1]]);
  assert.ok(!/Hamilton/.test(f.csv), 'the name typed into a room never reaches the file');
  assert.ok(/^</.test(byS[s[2]]), 'Library is words, not a code');
  assert.ok(/^</.test(byS[s[3]]), 'a code that is not on the list is shape only');
  assert.strictEqual(byS[s[4]], 'Smith 12', 'a code shape the admin put on the list');
});

test('a school with no list shows every room as its shape', () => {
  const app = fresh();
  const [k] = labs(app, 'NHS');
  assert.ok(app.call('editDevice', k, { room: 'Room 204' }).value.ok);
  const rows = csvRows(app.call('exportTable', 'Devices', 'ai', 'download').value.csv);
  const r = rows.find((x) => x[col(rows, 'Serial')] === k);
  assert.ok(/^</.test(r[col(rows, 'Room')]), r[col(rows, 'Room')]);
});

test('a room on the list of another school is not kept: the list is the row school', () => {
  const app = fresh();
  const [k] = labs(app, 'NHS');
  assert.ok(app.call('editDevice', k, { room: 'Room 204' }).value.ok);
  app.call('saveRooms', 'NPS', { add: ['Room 204'] });
  const rows = csvRows(app.call('exportTable', 'Devices', 'ai', 'download').value.csv);
  const r = rows.find((x) => x[col(rows, 'Serial')] === k);
  assert.ok(/^</.test(r[col(rows, 'Room')]));
});

test('the wide Log file keeps a room old or new only when it is on the device school list and a code', () => {
  const app = fresh();
  const [k] = labs(app, 'NPS');
  app.call('saveRooms', 'NPS', { add: ['Room 204', 'Mrs Jones lab'] });
  assert.ok(app.call('editDevice', k, { room: 'Room 204' }).value.ok);
  assert.ok(app.call('editDevice', k, { room: 'Mrs Jones lab' }).value.ok);
  const f = app.call('exportLog', 'ai', 'download').value;
  assert.ok(!/Jones/.test(f.csv), 'a name in a room is never kept');
  const rows = csvRows(f.csv);
  const newAt = col(rows, 'Room new'), oldAt = col(rows, 'Room old');
  const mine = rows.slice(1).filter((r) => r[col(rows, 'Serial')] === k && (r[newAt] || r[oldAt]));
  assert.ok(mine.some((r) => r[newAt] === 'Room 204'), 'the coded room stays');
  assert.ok(mine.some((r) => r[oldAt] === 'Room 204' && /^</.test(r[newAt])), 'the second change: old is kept, new is words');
  // The Log of a list change (no serial) has no room column to show.
});

test('the problem report quotes a room as its shape', () => {
  const app = fresh();
  const [k] = labs(app, 'NPS');
  app.call('saveRooms', 'NPS', { add: ['Room 204'] });
  assert.ok(app.call('editDevice', k, { room: 'Room 204' }).value.ok);
  const rep = app.call('problemReport', { error: 'x', page: 'search', doing: 'editing Room 204' }).value;
  assert.ok(!/Room 204/.test(rep.text.split('Last 5 Log entries:')[0]), 'what was typed is shape only');
});

test('the Rooms tab is not an exportable table and its columns have no kinds to leak', () => {
  const app = fresh();
  assert.match(app.call('exportTable', 'Rooms', 'ai', 'download').error, /No such table to export/);
});

test('the room kinds read a code the way a person writes one', () => {
  const app = fresh();
  const code = app.ctx.Core.roomLooksLikeCode;
  ['204', 'Room 204', 'Rm 204', 'Rm204', 'B-12', 'Room B12', 'Lab 3', 'Gym 1', '204A', 'R204'].forEach((v) => assert.strictEqual(code(v), true, v));
  ['', 'Library', 'Mr Hamilton 12', 'Room 20456', 'Front lobby', 'Room 204 (Mr Smith)', 'x'.repeat(13), '12 34'].forEach((v) => assert.strictEqual(code(v), false, v));
});

test('near-duplicate keys drop Room and Rm, punctuation, case and leading zeros, and nothing more', () => {
  const app = fresh();
  const near = app.ctx.Core.roomNearKey;
  assert.strictEqual(near('Rm 204'), near('Room 204'));
  assert.strictEqual(near('R204'), near('204'));
  assert.strictEqual(near('Room 04'), near('4'));
  assert.strictEqual(near('Room B-12'), near('b12'));
  assert.notStrictEqual(near('Room 204'), near('Room 205'));
  assert.notStrictEqual(near('Lab 3'), near('3'), 'a word other than Room or Rm is part of the name');
  assert.notStrictEqual(near('Room 204A'), near('Room 204'));
});

test('rooms sort in natural order, so Room 2 comes before Room 10', () => {
  const app = fresh();
  app.call('saveRooms', 'NPS', { add: ['Room 10', 'Room 2', 'Gym', 'Room 1'] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(app.call('roomLists').value.NPS)), ['Gym', 'Room 1', 'Room 2', 'Room 10']);
});
