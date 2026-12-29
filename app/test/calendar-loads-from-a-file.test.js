// The school calendar file (T76, ADR-0005 rule 92, docs/school-calendar-format.md): the forgiving reader, the checks and the
// school-day count, on the real 2026-27 calendar, the two files the AI prompt made, the made-up sample, and inline files.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp } = require('../local/app');

const FIX = path.join(__dirname, '..', '..', 'fixtures');
const file = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const C = makeApp().ctx.Calendar;
const SCHOOLS = ['NPS', 'NES', 'NHS', 'CO'];
const read = (text) => JSON.parse(JSON.stringify(C.read(text, { schools: SCHOOLS })));
const plain = (x) => JSON.parse(JSON.stringify(x));
const HEAD = 'date,end,kind,name,school\n';
// A small clean year: 1 Sep to 30 Jun 2027 with the usual breaks, so a test changes one thing at a time.
const YEAR = HEAD + [
  '2026-09-01,,first-day,First day of school,', '2026-09-07,,no-school,Labor Day,', '2026-11-25,2026-11-27,no-school,Thanksgiving recess,',
  '2026-12-23,2027-01-01,no-school,Holiday recess,', '2027-02-15,2027-02-19,no-school,Winter break,', '2027-04-19,2027-04-23,no-school,Spring recess,',
  '2027-06-18,,last-day,Last day of school,'].join('\n') + '\n';

test('the real 2026-27 calendar: 180 school days and the printed month totals', () => {
  const r = read(file('school-calendar-2026-27.csv'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual([r.schoolYear, r.first, r.last, r.days], ['2026-27', '2026-09-01', '2027-06-18', 180]);
  assert.deepStrictEqual(r.months.map((m) => m.days), [20, 21, 16, 16, 19, 15, 22, 17, 20, 14]);
  assert.deepStrictEqual(r.months.map((m) => m.month), ['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06']);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.warnings, []);
  assert.strictEqual(r.breaks.length, 12, 'twelve breaks: Labor Day to Memorial Day');
  assert.deepStrictEqual(plain(r.breaks.find((b) => b.name === 'Thanksgiving recess')), { date: '2026-11-25', end: '2026-11-27', kind: 'no-school', name: 'Thanksgiving recess', school: '', days: 3 });
  assert.strictEqual(r.breaks.find((b) => b.kind === 'no-students').name, 'Election Day (staff PD)', 'a day staff work is a break for students');
  assert.deepStrictEqual(r.makeUp.map((x) => x.date), ['2027-06-22'], 'make-up days after the last day are listed');
  assert.deepStrictEqual([r.makeUpDays, r.lastSchoolDay], [3, '2027-06-24'], 'they are school days after the last day, and not in the 180 the calendar prints');
});

test('the two files the prompt produced (one LF, one CRLF) load to the same calendar as the real one', () => {
  const real = read(file('school-calendar-2026-27.csv'));
  const strip = (r) => r.rows.map((x) => [x.date, x.end, x.kind, x.school].join('|'));
  for (const f of ['school-calendar-2026-27.ai-run-3-lf.csv', 'school-calendar-2026-27.ai-run-2-crlf.csv']) {
    const text = file(f);
    const r = read(text);
    assert.strictEqual(r.ok, true, f);
    assert.strictEqual(r.days, 180, f);
    assert.deepStrictEqual(r.months, real.months, f);
    assert.deepStrictEqual(strip(r), strip(real), f + ' has the same rows and dates');
  }
  assert.ok(file('school-calendar-2026-27.ai-run-2-crlf.csv').includes('\r\n'), 'the CRLF fixture really has Windows line endings');
  assert.ok(!file('school-calendar-2026-27.ai-run-3-lf.csv').includes('\r'), 'and the other really does not');
});

test('the made-up sample: 177 school days, every kind, one school\'s own closure not counted for the district', () => {
  const r = read(file('school-calendar.sample.csv'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual([r.first, r.last, r.days], ['2026-09-08', '2027-06-16', 177]);
  assert.deepStrictEqual(r.perSchool, { NHS: 176 }, 'NHS closes one more day');
  assert.strictEqual(r.makeUp.length, 1);
  assert.deepStrictEqual([r.makeUpDays, r.lastSchoolDay], [2, '2027-06-18'], 'Thursday and Friday 17 and 18 June, after the last day (16 June)');
  assert.deepStrictEqual(r.warnings, []);
  assert.ok(r.breaks.some((b) => b.school === 'NHS' && b.name === 'Closing at one school only'));
});

test('line endings, a byte-order mark and a missing last newline all load the same', () => {
  const lf = YEAR, want = read(lf);
  assert.strictEqual(want.ok, true);
  const variants = { crlf: lf.replace(/\n/g, '\r\n'), bom: '\uFEFF' + lf, 'no final newline': lf.trimEnd(), 'old Mac': lf.replace(/\n/g, '\r'),
    'bom, crlf and no final newline': ('\uFEFF' + lf).replace(/\n/g, '\r\n').trimEnd() };
  Object.keys(variants).forEach((k) => assert.deepStrictEqual(read(variants[k]), want, k));
});

test('a whole copied AI answer loads: text before the header and after the rows is ignored, and the observances it listed are skipped', () => {
  // The shape of the first two real answers (2026-12-22): a label, the rows with note rows between them, then a blank line and the notes.
  const answer = [
    'Here is the calendar as a CSV file:', '', 'csv', '```csv',
    'date,end,kind,name,school',
    '2026-09-01,,first-day,School Opens - 1st Day,',
    '2026-09-07,,no-school,Labor Day,',
    '2026-09-11,,note,Rosh Hashanah (excused absence),',
    '2026-09-09,,no-school,Primary Day,',
    '2026-10-12,,no-school,Indigenous Peoples/Columbus Day,',
    '2026-11-03,,no-students,Election Day - PD Staff,',
    '2026-11-10,,early-dismissal,NHS Parent-Teacher Conf.,',
    '2026-11-11,,no-school,Veterans Day,',
    '2026-11-12,,early-dismissal,NHS Parent-Teacher Conf.,',
    '2026-11-25,2026-11-27,no-school,Thanksgiving Recess,',
    '2026-12-23,2027-01-01,no-school,Holiday Recess,',
    '2027-01-18,,no-school,MLK Jr. Day,',
    '2027-02-15,2027-02-19,no-school,Winter Break,',
    '2027-03-09,2027-03-10,note,Eid al-Fitr,',
    '2027-03-26,,no-school,Good Friday,',
    '2027-04-19,2027-04-23,no-school,Spring Recess,',
    '2027-05-31,,no-school,Memorial Day,',
    '2027-06-14,,note,Seniors Graduation,',
    '2027-06-18,,last-day,180th School Day - Last Class Day,',
    '2027-06-21,,no-school,Juneteenth,',
    '2027-06-22,,make-up,Emergency Closure Make-Up Day,',
    '2027-06-23,,make-up,Emergency Closure Make-Up Day,',
    '2027-06-24,,make-up,Emergency Closure Make-Up Day,',
    '```', '',
    '1. NEEDS YOUR EYES', 'Parent-teacher conferences were left out.', '2027-06-30,,no-school,This line is in the notes and must not be read,',
    '', '2. SCHOOL DAYS', 'There are 180 school days from 9/1/2026 to 6/18/2027.'].join('\n');
  const r = read(answer);
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.strictEqual(r.days, 180);
  assert.deepStrictEqual(r.months.map((m) => m.days), [20, 21, 16, 16, 19, 15, 22, 17, 20, 14]);
  assert.deepStrictEqual(plain(r.skipped), { note: 3, 'early-dismissal': 2 }, 'the notes and early dismissals are skipped and counted');
  assert.strictEqual(r.rows.length, 18, 'the rows the tool keeps (no note, no early dismissal)');
  assert.strictEqual(r.rows.some((x) => /must not be read/.test(x.name)), false, 'reading stops at the first code fence');
  assert.deepStrictEqual(plain(r.stop), { line: 29, why: 'a code fence' });
  assert.ok(r.ignored >= 5, 'the lines after the rows are counted as ignored');
  // Juneteenth after the last day never changes the count (said to be ignored); the make-up days after it are extra school days, not in the 180.
  assert.ok(r.warnings.some((w) => /Juneteenth/.test(w) && /ignored/.test(w)), r.warnings.join(' | '));
  assert.strictEqual(r.makeUp.length, 3);
  assert.deepStrictEqual([r.makeUpDays, r.lastSchoolDay], [3, '2027-06-24']);
});

test('without a code fence the reader stops at the first blank line, and at the first line that is not a row', () => {
  const rows = '2026-09-01,,first-day,Start,\n2026-12-23,2027-01-01,no-school,Winter,\n2027-06-18,,last-day,End,\n';
  const a = read('Sure!\n\n' + HEAD + rows + '\nSchool days: 177\n2026-10-12,,no-school,after the blank,\n');
  assert.deepStrictEqual([a.ok, a.rows.length, a.stop.why], [true, 3, 'a blank line']);
  const b = read(HEAD + rows + 'Notes follow here\n2026-10-12,,no-school,never read,\n');
  assert.deepStrictEqual([b.ok, b.rows.length, b.stop.why], [true, 3, 'a line that is not a row']);
  const indented = read('   ' + HEAD.trim() + '\n' + rows.split('\n').map((l) => '   ' + l).join('\n'));
  assert.deepStrictEqual([indented.ok, indented.rows.length], [true, 3], 'indented lines are fine');
  assert.strictEqual(read(HEAD.toUpperCase() + rows).ok, true, 'the header in capitals is the same header');
});

test('quoted names and a missing school column are read', () => {
  const r = read(HEAD + '2026-09-01,,first-day,"First day, all schools",\n2026-12-23,2027-01-01,no-school,"Winter ""break""",\n2027-06-18,,last-day,End\n');
  assert.strictEqual(r.ok, true, r.errors.join(' '));
  assert.deepStrictEqual(r.rows.map((x) => x.name), ['First day, all schools', 'Winter "break"', 'End']);
  assert.ok(r.warnings.some((w) => /no school column/.test(w)));
});

test('errors name the line and stop a Save: header, date, end, kind, school, first and last day, order', () => {
  const err = (text) => read(text).errors.join(' | ');
  assert.match(err('hello\n2026-09-01,,first-day,x,\n'), /No header line found/);
  assert.match(err('date,kind,end,name,school\n2026-09-01,,first-day,x,\n'), /must be exactly date,end,kind,name,school.*starts with “date,kind,end/);
  assert.match(err(YEAR.replace('2026-09-07,,no-school', '2026-13-45,,no-school')), /Line 3: “2026-13-45” is not a date written YYYY-MM-DD/);
  assert.match(err(YEAR.replace('2026-09-07,,no-school', '2026-9-7,,no-school')), /Line 3: “2026-9-7” is not a date/);
  assert.match(err(YEAR.replace('2026-11-25,2026-11-27', '2026-11-25,2026-11-20')), /Line 4: the end \(2026-11-20\) is before the date \(2026-11-25\)/);
  assert.match(err(YEAR.replace('Labor Day,', 'Labor Day,XYZ')), /Line 3: the school “XYZ” is not one of NPS, NES, NHS, CO/);
  assert.match(err(YEAR.replace(',no-school,Labor Day', ',closed,Labor Day')), /Line 3: the kind “closed” is not one of first-day, last-day, no-school, no-students, make-up/);
  assert.match(err(YEAR.replace(',no-school,Labor Day', ',snow-day,Labor Day')), /Line 3: the kind “snow-day” is not one of first-day, last-day, no-school, no-students, make-up\.$/, 'no snow-day kind in a file');
  assert.match(err(YEAR.replace(',no-school,Labor Day', ',open,Labor Day')), /Line 3: the kind “open” is not one of/);
  assert.match(err(YEAR.replace(',no-school,Labor Day,', ',no-school,Labor, Day,')), /Line 3: 6 columns instead of 5.*comma inside the name/);
  assert.match(err(YEAR + '2027-06-19,,first-day,Another,\n'), /2 first-day rows with no school/);
  assert.match(err(YEAR.replace('2027-06-18,,last-day,Last day of school,\n', '')), /no last-day row/);
  assert.match(err(YEAR.replace('2026-09-01,,first-day,First day of school,\n', '')), /no first-day row/);
  assert.match(err(HEAD + '2026-09-01,,first-day,x,\n'), /no last-day row/);
  assert.match(err(YEAR.replace('2027-06-18,,last-day', '2026-08-30,,last-day')), /is not before the last day|comes before the row above/);
  assert.match(err(YEAR.replace('2027-06-18,,last-day', '2027-10-18,,last-day')), /13 months or more apart/);
  const unsorted = YEAR.replace('2026-09-07,,no-school,Labor Day,\n', '2027-03-01,,no-school,Late,\n');
  assert.match(err(unsorted), /Line 3: 2027-03-01 comes before the row above|Line 4: 2026-11-25 comes before the row above it: rows must be oldest first/);
  assert.match(err(HEAD), /no rows under its header/);
  ['', 'nothing at all', '   \n\n'].forEach((t) => assert.strictEqual(read(t).ok, false));
  assert.strictEqual(read(YEAR + 'x').ok, true, 'a trailing non-row line just ends the file');
  const twice = YEAR + '2027-06-19,,last-day,Again,\n';
  assert.match(err(twice), /2 last-day rows with no school/);
  const school = YEAR + '2027-06-19,,first-day,One school,NHS\n2027-06-20,,first-day,One school twice,NHS\n';
  assert.match(err(school), /a second first-day row for NHS/);
});

test('warnings do not stop a Save: a break on a weekend, a make-up day that counts, rows outside the year, two rows on one day, too few or too many days', () => {
  const w = (text) => read(text).warnings.join(' | ');
  const sat = YEAR.replace('2026-09-07,,no-school,Labor Day,', '2026-09-05,2026-09-06,no-school,Weekend only,');
  assert.match(w(sat), /Line 3: “Weekend only” falls only on a weekend/);
  assert.strictEqual(read(sat).ok, true);
  assert.match(w(YEAR.replace('2027-06-18,,last-day,Last day of school,', '2027-06-18,,last-day,Last day of school,\n2027-06-18,,make-up,Late make-up,').replace('2027-04-19,2027-04-23,no-school,Spring recess,\n', '2027-04-19,2027-04-23,no-school,Spring recess,\n2027-05-10,,make-up,Used make-up day,\n')), /Line 8: the make-up day 2027-05-10 is not after the last day, so it counts/);
  assert.match(w(YEAR.replace('2026-09-07,,no-school,Labor Day,', '2026-08-20,,no-school,Summer closing,')), /“Summer closing” is outside the first day to the last day, so it is ignored/);
  assert.match(w(YEAR.replace('2026-09-07,,no-school,Labor Day,', '2026-09-07,,no-school,Labor Day,\n2026-09-07,,no-students,Also this day,')), /Lines 3 and 4 both cover 2026-09-07/);
  assert.match(w(YEAR.replace('2027-06-18,,last-day', '2026-12-18,,last-day').replace('2026-12-23,2027-01-01,no-school,Holiday recess,\n2027-02-15,2027-02-19,no-school,Winter break,\n2027-04-19,2027-04-23,no-school,Spring recess,\n', '')), /Only \d+ school days: most years have about 180/);
  assert.match(w(YEAR.replace('2026-09-01,,first-day', '2026-08-03,,first-day').replace('2027-06-18,,last-day', '2027-07-30,,last-day')), /\d+ school days: most years have about 180/);
  assert.match(w(YEAR.replace('2026-09-07,,no-school,Labor Day,', '2026-09-01,,no-school,Opening closed,')), /covers the first day/);
  assert.match(w(YEAR.replace('2026-09-01,,first-day', '2026-09-05,,first-day')), /the first-day \(2026-09-05\) is on a weekend/);
});

test('early dismissals and notes never change a count; closures for one school change only that school\'s count', () => {
  const plainYear = read(YEAR);
  const withExtras = read(YEAR.replace('2026-09-07,,no-school,Labor Day,\n', '2026-09-07,,no-school,Labor Day,\n2026-10-09,,early-dismissal,Half day,\n2026-10-20,,note,Picture day,\n'));
  assert.strictEqual(withExtras.days, plainYear.days);
  assert.deepStrictEqual(plain(withExtras.skipped), { note: 1, 'early-dismissal': 1 });
  const nhs = read(YEAR.replace('2027-06-18,,last-day', '2027-04-30,,no-school,NHS only,NHS\n2027-05-03,,no-students,NHS staff day,NHS\n2027-06-18,,last-day'));
  assert.deepStrictEqual([nhs.days, nhs.perSchool], [plainYear.days, { NHS: plainYear.days - 2 }]);
  const own = read(YEAR.replace('2027-06-18,,last-day', '2027-06-14,,last-day,NHS ends earlier,NHS\n2027-06-18,,last-day'));
  assert.strictEqual(own.perSchool.NHS, plainYear.days - 4, 'a school\'s own last-day row overrides the district\'s: 14 to 18 June is 5 days minus the day itself');
});
