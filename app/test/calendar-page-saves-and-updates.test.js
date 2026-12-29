// The School calendar page (T76, ADR-0005 rule 92): open to every technician; Save replaces that school year's rows and writes one
// Log line; loading again shows what changed; the Calendar tab is a tab like the others (set up, archived, never edited by hand).
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const STAFF = 'chorner@nssk12.org';
const FIX = path.join(__dirname, '..', '..', 'fixtures');
const file = (n) => fs.readFileSync(path.join(FIX, n), 'utf8');
const REAL = file('school-calendar-2026-27.csv');
const plain = (x) => JSON.parse(JSON.stringify(x));
const at = (app, iso) => { app.ctx.now_ = () => new Date(iso + 'T15:00:00Z'); return app; };
const calLog = (app) => app.rows('Log').filter((r) => r.action === 'School calendar');
const fresh = (as) => at(makeApp({ as: as || TECH }).schools(), '2026-12-22');

test('the Calendar tab is part of the master record: set up, with its columns, and empty until a calendar is saved', () => {
  const app = makeApp({ as: TECH });
  assert.deepStrictEqual(plain(app.ctx.Schema.tabs.Calendar), ['Date', 'End', 'Kind', 'Name', 'School', 'School_Year', 'Loaded_By', 'Loaded_At']);
  assert.deepStrictEqual(plain(app.book.tab('Calendar')), [plain(app.ctx.Schema.tabs.Calendar)]);
  const st = app.call('calendarState').value;
  assert.strictEqual(st.loaded, false);
  assert.deepStrictEqual([st.years, st.events], [[], []]);
  assert.strictEqual(st.step.ok, false, 'no calendar: step 0 is not true');
  assert.strictEqual(app.ctx.Calendar.current(), null);
});

test('any technician reads, checks and saves a calendar; a staff member who is not a technician is refused', () => {
  const app = fresh(TECH);
  const p = app.call('previewCalendar', REAL).value;
  assert.deepStrictEqual([p.ok, p.schoolYear, p.days, p.breaks.length, p.rows], [true, '2026-27', 180, 12, 15]);
  assert.strictEqual(p.changes.had, false, 'nothing saved for that year yet');
  assert.strictEqual(app.book.tab('Calendar').length, 1, 'a preview writes nothing');
  assert.strictEqual(calLog(app).length, 0);
  const r = app.call('saveCalendar', REAL).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.message, 'Saved the 2026-27 calendar: 180 school days, 12 breaks, and 3 make-up days after the last day.');
  assert.strictEqual(app.rows('Calendar').length, 15);
  assert.ok(app.as(STAFF).call('saveCalendar', REAL).error, 'a staff member who is not a technician cannot');
  assert.ok(app.as('').call('calendarState').error);
});

test('Save keeps every row stamped with the school year and who loaded it, and writes one Log line (who, which year, school days and breaks)', () => {
  const app = fresh(TECH);
  app.call('saveCalendar', REAL);
  const rows = app.rows('Calendar');
  assert.ok(rows.every((x) => x.schoolYear === '2026-27' && x.loadedBy === TECH && /^2026-12-22T15:00/.test(x.loadedAt)));
  assert.deepStrictEqual(rows.slice(0, 2).map((x) => [x.date, x.end, x.kind, x.name, x.school]), [
    ['2026-09-01', '', 'first-day', 'First day of school', ''], ['2026-09-07', '', 'no-school', 'Labor Day', '']]);
  const log = calLog(app);
  assert.strictEqual(log.length, 1);
  assert.deepStrictEqual([log[0].tech, log[0].system, log[0].field, log[0].old, log[0]['new']],
    [TECH, 'Setting', 'school calendar', '', '2026-27: 180 school days, 12 breaks, 2026-09-01 to 2027-06-18, plus 3 make-up days after the last day']);
  // The page state: the year, its numbers, who loaded it, the rows in date order.
  const st = app.call('calendarState').value;
  assert.deepStrictEqual([st.loaded, st.shown, st.years.length], [true, '2026-27', 1]);
  const y = st.years[0];
  assert.deepStrictEqual([y.first, y.last, y.days, y.breaks, y.months.map((m) => m.days)], ['2026-09-01', '2027-06-18', 180, 12, [20, 21, 16, 16, 19, 15, 22, 17, 20, 14]]);
  assert.strictEqual(y.loadedBy, 'Andrea Stella', 'by name, from People');
  assert.deepStrictEqual(st.events.map((e) => e.date), st.events.map((e) => e.date).slice().sort());
  assert.strictEqual(st.today, '2026-12-22');
  assert.strictEqual(st.step.ok, true, 'this summer prepares 2026-27: a calendar covers it');
});

test('loading the same file again changes nothing and writes no Log line; the AI-made LF and CRLF files are the same calendar', () => {
  const app = fresh(TECH);
  app.call('saveCalendar', REAL);
  const again = app.call('previewCalendar', REAL).value;
  assert.deepStrictEqual([again.same, again.changes.added, again.changes.removed], [true, [], []]);
  const r = app.call('saveCalendar', REAL).value;
  assert.match(r.message, /already saved for 2026-27\. Nothing changed/);
  assert.strictEqual(calLog(app).length, 1);
  for (const f of ['school-calendar-2026-27.ai-run-3-lf.csv', 'school-calendar-2026-27.ai-run-2-crlf.csv']) {
    const p = app.call('previewCalendar', file(f)).value;
    assert.deepStrictEqual([p.ok, p.days, p.changes.added, p.changes.removed, p.changes.renamed > 0], [true, 180, [], [], true], f + ': the same rows; only a few names differ in capitals');
  }
});

test('updating: the preview says what changed against the saved calendar; Save replaces that year\'s rows (no duplicates) and logs old and new', () => {
  const app = fresh(TECH);
  app.call('saveCalendar', REAL);
  // Days made up: Teachers day added, the last day moved onto the first make-up day.
  const changed = REAL.replace('2027-05-31,,no-school,Memorial Day,', '2027-04-30,,no-school,Teachers day,\n2027-05-31,,no-school,Memorial Day,')
    .replace('2027-06-18,,last-day,Last day of school,\n2027-06-22,2027-06-24,make-up,Emergency closure make-up days,', '2027-06-22,,last-day,Last day of school,');
  const p = app.call('previewCalendar', changed).value;
  assert.strictEqual(p.ok, true);
  assert.deepStrictEqual(plain(p.changes.days), { was: 180, now: 181 }, 'one day closed, and 21 and 22 June are school days now');
  assert.deepStrictEqual([p.changes.last.was, p.changes.last.now], ['2027-06-18', '2027-06-22']);
  assert.deepStrictEqual(p.changes.added.map((x) => x.split(':')[0]), ['2027-04-30', '2027-06-22']);
  assert.deepStrictEqual(p.changes.removed.map((x) => x.split(':')[0]), ['2027-06-18', '2027-06-22 to 2027-06-24']);
  assert.strictEqual(app.rows('Calendar').length, 15, 'a preview changes nothing');
  const r = app.call('saveCalendar', changed).value;
  assert.match(r.message, /^Updated the 2026-27 calendar: 181 school days, 13 breaks\.$/);
  const rows = app.rows('Calendar');
  assert.strictEqual(rows.length, 15, '15 rows before, 15 after: the year\'s rows were replaced, not added to');
  assert.strictEqual(rows.filter((x) => x.kind === 'last-day').length, 1);
  assert.strictEqual(rows.find((x) => x.kind === 'last-day').date, '2027-06-22');
  const log = calLog(app);
  assert.strictEqual(log.length, 2);
  assert.deepStrictEqual([log[1].old, log[1]['new']], ['2026-27: 180 school days, 12 breaks, 2026-09-01 to 2027-06-18, plus 3 make-up days after the last day', '2026-27: 181 school days, 13 breaks, 2026-09-01 to 2027-06-22']);
  const y = app.call('calendarState').value.years[0];
  assert.deepStrictEqual([y.last, y.end, y.makeUpDays], ['2027-06-22', '2027-06-22', 0], 'the page shows the current last day');
});

test('a file with an error is refused whole with the reasons, and nothing is written; warnings alone do not stop a Save', () => {
  const app = fresh(TECH);
  const bad = REAL.replace('2026-09-07,,no-school', '2026-13-01,,no-school');
  assert.strictEqual(app.call('previewCalendar', bad).value.ok, false);
  assert.match(app.call('saveCalendar', bad).error, /The calendar was not saved\. Line 3: “2026-13-01” is not a date written YYYY-MM-DD/);
  assert.match(app.call('saveCalendar', 'nothing like a calendar').error, /No header line found/);
  assert.match(app.call('saveCalendar', REAL.replace('Labor Day,', 'Labor Day,XYZ')).error, /the school “<text 3 chars: 3 letters, 0 digits>” is not one of NES, NPS, NHS/); // the file's own word is only its shape in a thrown error, which reaches the execution log
  assert.strictEqual(app.rows('Calendar').length, 0);
  assert.strictEqual(calLog(app).length, 0);
  const warn = REAL.replace('2026-09-07,,no-school,Labor Day,', '2026-09-05,2026-09-06,no-school,A weekend,');
  assert.strictEqual(app.call('saveCalendar', warn).value.ok, true);
});

// Rule 93 (an assumed snow day) was withdrawn on 2026-12-22. A Calendar tab written before then may hold its two tool kinds.
function oldToolRows(app) {
  const tx = app.ctx.Store.tx('nightly copy', 'School calendar');
  tx.append('Calendar', { date: '2026-12-07', end: '', kind: 'snow-day', name: 'Assumed snow day: 6% of NPS student devices active', school: 'NPS', schoolYear: '2026-27', loadedBy: 'nightly copy', loadedAt: tx.when });
  tx.append('Calendar', { date: '2026-12-07', end: '', kind: 'open', name: 'It was a school day', school: 'NPS', schoolYear: '2026-27', loadedBy: TECH, loadedAt: tx.when });
  app.ctx.Store.commit(tx);
}

test('a Calendar tab that still holds an old snow-day and open row loads: they are ignored in every count, the page and the list', () => {
  const app = fresh(TECH);
  app.call('saveCalendar', REAL);
  const before = plain(app.call('calendarState').value);
  oldToolRows(app);
  assert.strictEqual(app.rows('Calendar').filter((x) => x.kind === 'snow-day' || x.kind === 'open').length, 2);
  const st = app.call('calendarState').value;
  assert.deepStrictEqual(plain(st.years), before.years, 'the school year adds up the same');
  assert.strictEqual(st.years[0].perSchool.NPS, undefined, 'the day is still a school day at NPS');
  assert.strictEqual(app.ctx.Calendar.schoolDays('2026-12-04', '2026-12-08', 'NPS'), 2, 'Monday 7 December counts');
  assert.ok(st.events.every((e) => e.kind !== 'snow-day' && e.kind !== 'open'), 'the page lists neither');
  assert.strictEqual(st.snow, undefined, 'and has no snow section');
  assert.strictEqual(app.ctx.Calendar.preview(REAL).same, true, 'loading the same file again is still "nothing changed"');
  assert.strictEqual(app.call('calendarOpenDay', '2026-12-07', 'NPS').error !== undefined, true, 'there is no "It was a school day" call any more');
});

test('loading a changed file for that year replaces the old tool rows along with the rest', () => {
  const app = fresh(TECH);
  app.call('saveCalendar', REAL);
  oldToolRows(app);
  app.call('saveCalendar', REAL.replace('2027-05-31,,no-school,Memorial Day,', '2027-04-30,,no-school,Teachers day,\n2027-05-31,,no-school,Memorial Day,'));
  assert.deepStrictEqual(app.rows('Calendar').filter((x) => x.kind === 'snow-day' || x.kind === 'open'), []);
  assert.strictEqual(app.rows('Calendar').length, 16);
});

test('an archive copies the Calendar tab like every other tab', () => {
  const app = fresh(ADMIN);
  app.call('saveCalendar', REAL);
  assert.ok(app.call('archiveNow').value.ok);
  const f = Object.values(app.gas.state.drive.files).find((x) => /^Inventory \d{4}-\d{2}-\d{2}/.test(x.name));
  const copy = app.gas.books[f.id];
  assert.strictEqual(copy.tab('Calendar').length, 16, 'the header and the 15 rows');
});

test('the Calendar tab is locked like the others: nobody edits it by hand', () => {
  const app = makeApp({ as: ADMIN });
  assert.ok(app.ctx.Schema.tabs.Calendar);
  assert.strictEqual(typeof app.gas.book.getSheetByName('Calendar').getProtections, 'function');
  app.as(app.gas.state.owner);
  assert.ok(app.call('setupSheet').value.indexOf('Calendar') >= 0, 'setupSheet makes and locks it');
});
