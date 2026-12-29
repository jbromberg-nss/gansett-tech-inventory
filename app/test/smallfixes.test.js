// Small hardening fixes from the review: the CSV formula guard covers a leading tab or CR, the page that refuses a visitor and the
// school-code lists escape what they print, and a Schools tab cell that cannot be read is kept, not erased by the next save.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

test('the CSV formula guard also covers a cell that starts with a tab or a carriage return (OWASP lists both)', () => {
  const app = makeApp({ as: TECH });
  const out = app.ctx.Plan.csv({ header: ['a'], rows: [['=1+1'], ['+1'], ['-1'], ['@SUM(A1)'], ['\t=1'], ['\r=1'], ['plain'], ['1-2']] });
  const lines = out.split('\r\n');
  assert.deepStrictEqual(plain(lines.slice(1, 5)), ["'=1+1", "'+1", "'-1", "'@SUM(A1)"]);
  assert.strictEqual(lines[5], "'\t=1");
  assert.ok(out.includes("\"'\r=1\""), 'the CR cell is quoted and guarded');
  assert.deepStrictEqual(plain(lines.slice(7, 9)).filter((x) => x === 'plain' || x === '1-2').length, 2, 'ordinary text is untouched');
  const page = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
  assert.ok(page.includes('[=+\\-@\\t\\r]'), 'the page\'s own CSV (Bulk selection export) has the same guard');
  assert.ok(!/\/\^\[=\+\\-@\]\//.test(page));
});

test('the page that refuses a visitor escapes the message it prints', () => {
  const app = makeApp({ as: TECH });
  app.ctx.Gate.require = () => { const e = new Error('Not <b>allowed</b> & "quoted"'); e.name = 'UserError'; throw e; };
  const html = app.ctx.doGet({ parameter: {} }).getContent();
  assert.ok(html.includes('Not &lt;b&gt;allowed&lt;/b&gt; &amp; &quot;quoted&quot;'), html);
  assert.ok(!html.includes('<b>allowed'));
});

test('school codes go into the page\'s lists through esc(): every <option> and checkbox built from a school code', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
  const bad = [];
  page.split('\n').forEach((line, i) => {
    // an <option> or checkbox whose text or value is a bare variable: '>' + x + '</option>' or value="' + x + '"
    const re = /(<option[^']*'|<option>')\s*\+\s*(?!esc\()([A-Za-z_.]+)\s*\+\s*'<\/option>|type="checkbox" value="' \+ (?!esc\()([A-Za-z_.]+) \+ '"/g;
    let m;
    while ((m = re.exec(line))) bad.push((i + 1) + ': ' + (m[2] || m[3]));
  });
  assert.deepStrictEqual(bad, []);
});

// --- a cell of the Schools tab that cannot be read is kept --------------------------------------------------

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(ADMIN);
  app.sheet = () => app.gas.book.getSheetByName('Schools');
  app.cell = (code, name) => {
    const T = app.ctx.Schema.tabs.Schools;
    return app.sheet().rows.find((r) => r[0] === code)[T.indexOf(name)];
  };
  return app;
}
function setCell(app, code, name, value) {
  const T = app.ctx.Schema.tabs.Schools;
  app.sheet().rows.find((r) => r[0] === code)[T.indexOf(name)] = value;
  app.ctx.Schools.forget();
}

test('a Ranges cell that is not readable shows as a problem on Management and a save of something else leaves it as it is', () => {
  const app = fresh();
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NPS').ranges = { 'lab station': { from: 1, to: 24 } };
  assert.ok(!app.call('saveSchools', list).error);
  const good = app.cell('NPS', 'Ranges');
  assert.ok(good, 'a range was saved');
  setCell(app, 'NPS', 'Ranges', '{"lab station": "1-24"'); // cut off: not JSON
  const st = app.call('schoolsState').value;
  assert.ok(st.problems.some((p) => /NPS/.test(p) && /Ranges/.test(p) && /left as it is/.test(p)), JSON.stringify(st.problems));
  assert.deepStrictEqual(plain(st.schools.find((s) => s.code === 'NPS').ranges), {}, 'read as no range');
  const edit = plain(st.schools);
  edit.find((s) => s.code === 'NES').name = 'Renamed Elementary';
  assert.ok(!app.call('saveSchools', edit).error);
  assert.strictEqual(app.cell('NPS', 'Ranges'), '{"lab station": "1-24"', 'the cell the save did not mean to touch is the cell it was');
  assert.strictEqual(app.call('schoolsState').value.schools.find((s) => s.code === 'NES').name, 'Renamed Elementary');
  // an admin who sets a range replaces it, and the problem goes
  const again = plain(app.call('schoolsState').value.schools);
  again.find((s) => s.code === 'NPS').ranges = { 'lab station': { from: 1, to: 20 } };
  assert.ok(!app.call('saveSchools', again).error);
  assert.deepStrictEqual(plain(JSON.parse(app.cell('NPS', 'Ranges'))), { 'lab station': '1-20' });
  assert.ok(!app.call('schoolsState').value.problems.some((p) => /Ranges/.test(p)));
});

test('a Usage cell that is not readable is kept the same way', () => {
  const app = fresh();
  setCell(app, 'NPS', 'Usage', '{"idle:spare":');
  const st = app.call('schoolsState').value;
  assert.ok(st.problems.some((p) => /NPS/.test(p) && /Usage/.test(p) && /left as it is/.test(p)), JSON.stringify(st.problems));
  const edit = plain(st.schools);
  edit.find((s) => s.code === 'NHS').name = 'Renamed High';
  assert.ok(!app.call('saveSchools', edit).error);
  assert.strictEqual(app.cell('NPS', 'Usage'), '{"idle:spare":');
});

test('an empty cell, or a copy set up before the column, is no problem: nothing is said and nothing is kept', () => {
  const app = fresh();
  assert.ok(!app.call('schoolsState').value.problems.some((p) => /Ranges|Usage/.test(p)));
  setCell(app, 'NPS', 'Ranges', '');
  setCell(app, 'NPS', 'Usage', '');
  assert.ok(!app.call('schoolsState').value.problems.some((p) => /Ranges|Usage/.test(p)));
});

// --- Audit: a device sitting in another school's OU ----------------------------------------------------------

test('Audit raises "sits in another school\'s OU" for an OU whose name merely contains "ood", and stays quiet for a Transition or out-of-district OU', () => {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(ADMIN);
  const list = plain(app.call('schoolsState').value.schools);
  list.find((s) => s.code === 'NPS').roleOus.spare = ''; // blank: the tool leaves a spare's OU alone, so only the school check can notice
  assert.ok(!app.call('saveSchools', list).error);
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS' && app.rows('GAdmin_Copy').some((c) => c.serial === d.serial));
  const put = (ou) => {
    const g = app.ctx.Store.read('GAdmin_Copy').find((r) => r.serial === spare.serial);
    app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: g._row, record: Object.assign({}, g, { orgUnit: ou }) }] });
    return app.call('auditList', '').value.findings.find((f) => f.id === 'school:' + spare.serial);
  };
  assert.ok(put('/NES/Wood'), 'an OU called Wood is not an out-of-district or Transition OU');
  assert.ok(put('/NES/Hoods/Spares'), 'nor is Hoods');
  assert.ok(!put('/OOD/Students/2031'), 'out-of-district placements are not another school\'s OU');
  assert.ok(!put('/NPS/Students/Transition'), 'a Transition OU belongs to no one school\'s devices');
  assert.ok(!put('/NPS/Spares'), 'its own school');
});
