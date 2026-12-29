// Each technician's own page settings (T51, ADR-0005 rules 33 and 36): the Tech_Prefs tab holds school, device group,
// column order, sort, filters and last search per technician; the page gets them once, with BOOT, and writes only what
// changed. One technician's settings never reach another's page. Hidden Audit findings are the team's, not a setting.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // NPS tech
const TECH2 = 'fvasseur@nssk12.org';    // NHS tech
const ADMIN = 'sdomenicali@nssk12.org';

const plain = (x) => JSON.parse(JSON.stringify(x));
const boot = (app) => JSON.parse(/var BOOT = (.*?);<\/script>/.exec(app.ctx.doGet({ parameter: {} }).getContent())[1]);
const rows = (app) => app.rows('Tech_Prefs');
// What the page saves for a technician who picked a school, grouped, searched and filtered.
const MINE = {
  school: 'NHS', group: 'kiosks', search: 'gasly',
  colorder: { 'search-laptops': ['serial', 'lastActive', 'status'] },
  sort: { 'search-laptops': [{ k: 'model', dir: -1 }] },
  filters: { 'search-laptops': { ex: { status: ['Spare'] }, txt: { model: 'pro' } } }
};

test('Tech_Prefs is a tab with Email, Key, Value and Updated; setup adds it to a copy set up before T51', () => {
  const app = makeApp({ as: TECH });
  assert.deepStrictEqual(plain(app.ctx.Schema.tabs.Tech_Prefs), ['Email', 'Key', 'Value', 'Updated']);
  const book = app.gas.book;
  assert.deepStrictEqual(plain(book.getSheetByName('Tech_Prefs').rows[0]), ['Email', 'Key', 'Value', 'Updated']);
  assert.strictEqual(book.getSheetByName('Tech_Prefs').getProtections().length, 1, 'locked like every tab');
  book.sheets = book.sheets.filter((x) => x.name !== 'Tech_Prefs');
  app.as(app.gas.state.owner);
  assert.ok(!app.call('setupSheet').error);
  assert.deepStrictEqual(plain(book.getSheetByName('Tech_Prefs').rows[0]), ['Email', 'Key', 'Value', 'Updated']);
  assert.deepStrictEqual(rows(app), []);
});

test('the page starts with no settings until a technician has saved some', () => {
  const app = makeApp({ as: TECH });
  assert.deepStrictEqual(boot(app).prefs, {});
});

test('savePrefs writes one row per setting, and the next sign-in gets them back as they were saved', () => {
  const app = makeApp({ as: TECH });
  const r = app.call('savePrefs', MINE).value;
  assert.deepStrictEqual(r.saved.sort(), Object.keys(MINE).sort());
  assert.deepStrictEqual(r.skipped, []);
  const got = rows(app);
  assert.strictEqual(got.length, 6);
  assert.ok(got.every((x) => x.email === TECH && /^\d{4}-\d\d-\d\dT/.test(x.updated)));
  assert.strictEqual(got.find((x) => x.key === 'school').value, '"NHS"', 'the value column holds JSON');
  assert.deepStrictEqual(boot(app).prefs, plain(MINE));
});

test('settings are per technician: a second technician sees none of the first one\'s, and saves their own beside them', () => {
  const app = makeApp({ as: TECH });
  app.call('savePrefs', MINE);
  app.as(TECH2);
  assert.deepStrictEqual(boot(app).prefs, {}, 'no leak to another technician');
  const theirs = { school: 'NES', group: 'all', filters: { audit: { ex: {}, txt: { finding: 'idle' } } } };
  assert.ok(app.call('savePrefs', theirs).value.saved.length === 3);
  assert.deepStrictEqual(boot(app).prefs, plain(theirs));
  app.as(TECH);
  assert.deepStrictEqual(boot(app).prefs, plain(MINE), 'and the first one\'s are untouched');
  app.as(ADMIN);
  assert.deepStrictEqual(boot(app).prefs, {}, 'an admin has their own too');
  assert.deepStrictEqual([...new Set(rows(app).map((x) => x.email))].sort(), [TECH, TECH2].sort());
});

test('a technician can write only their own row: an email inside the settings, or a key of someone else\'s, goes nowhere', () => {
  const app = makeApp({ as: TECH });
  app.call('savePrefs', { school: 'NPS' });
  app.as(TECH2);
  app.call('savePrefs', JSON.parse('{"school":"NES","email":"' + TECH + '","Email":"' + TECH + '","__proto__":{"x":1}}'));
  assert.deepStrictEqual(rows(app).map((x) => [x.email, x.key, x.value]), [[TECH, 'school', '"NPS"'], [TECH2, 'school', '"NES"']]);
  app.as(TECH);
  assert.deepStrictEqual(boot(app).prefs, { school: 'NPS' });
});

test('only known settings are kept; a null removes one; a setting that will not fit a cell is skipped and named', () => {
  const app = makeApp({ as: TECH });
  const r = app.call('savePrefs', { school: 'NPS', theme: 'dark', colorder: undefined, search: 'x'.repeat(40001) }).value;
  assert.deepStrictEqual(r.saved, ['school']);
  assert.deepStrictEqual(r.skipped, ['search']);
  assert.deepStrictEqual(boot(app).prefs, { school: 'NPS' });
  app.call('savePrefs', { school: null });
  assert.deepStrictEqual(rows(app), []);
  assert.deepStrictEqual(plain(app.call('savePrefs', 'nonsense').error || ''), 'Nothing to save.');
});

test('a setting that did not change writes nothing; a changed one updates its own row, never a second one', () => {
  const app = makeApp({ as: TECH });
  app.call('savePrefs', { school: 'NPS', group: 'laptops' });
  const first = rows(app);
  app.ctx.now_ = () => new Date('2027-01-05T10:00:00Z');
  assert.deepStrictEqual(app.call('savePrefs', { school: 'NPS', group: 'laptops' }).value.saved, []);
  assert.deepStrictEqual(rows(app), first, 'the same values: the rows are exactly as they were');
  assert.deepStrictEqual(app.call('savePrefs', { school: 'NPS', group: 'kiosks' }).value.saved, ['group']);
  const now = rows(app);
  assert.strictEqual(now.length, 2);
  assert.deepStrictEqual(now.map((x) => [x.key, x.value]), [['school', '"NPS"'], ['group', '"kiosks"']]);
  assert.strictEqual(now[0].updated, first[0].updated, 'the school row was not touched');
  assert.strictEqual(now[1].updated, '2027-01-05T10:00:00.000Z');
});

test('savePrefs is not a record change: no Log entry, and the Log is not read or grown', () => {
  const app = makeApp({ as: TECH });
  const before = app.rows('Log').length;
  app.call('savePrefs', MINE);
  assert.strictEqual(app.rows('Log').length, before);
});

test('a copy set up before T51 still opens the page (no settings), and says what to run when a save is refused', () => {
  const app = makeApp({ as: TECH });
  app.gas.book.sheets = app.gas.book.sheets.filter((x) => x.name !== 'Tech_Prefs');
  assert.deepStrictEqual(boot(app).prefs, {});
  assert.match(app.call('savePrefs', { school: 'NPS' }).error, /no Tech_Prefs tab\. Run setupSheet/);
});

test('an unreadable value in the tab is ignored, not fatal', () => {
  const app = makeApp({ as: TECH });
  app.call('savePrefs', { school: 'NPS', group: 'kiosks' });
  const sh = app.gas.book.getSheetByName('Tech_Prefs');
  sh.rows[2][2] = '{not json';
  assert.deepStrictEqual(boot(app).prefs, { school: 'NPS' });
});

test('an Archive copy carries the Tech_Prefs tab with everyone\'s settings', () => {
  const app = makeApp({ as: ADMIN });
  app.call('savePrefs', { school: 'NPS', search: 'gasly' });
  app.as(TECH);
  app.call('savePrefs', MINE);
  app.as(ADMIN);
  app.call('saveArchive', { weekly: true, folder: 'Backups' });
  assert.ok(app.call('archiveNow').value.ok);
  const file = Object.values(app.gas.state.drive.files).find((f) => /^Inventory \d{4}-\d\d-\d\d \d{4}$/.test(f.name));
  const tab = app.gas.books[file.id].tab('Tech_Prefs');
  assert.ok(tab, 'the copy has the tab');
  assert.deepStrictEqual(tab[0], ['Email', 'Key', 'Value', 'Updated']);
  assert.strictEqual(tab.length - 1, 8, 'two technicians, 2 + 6 settings');
});

test('the settings are not an export: neither a full nor an AI-safe file can be made of Tech_Prefs, and no other export reads it', () => {
  const app = makeApp({ as: ADMIN });
  app.call('savePrefs', { search: 'a student name typed in Search', school: 'NPS' });
  for (const kind of ['full', 'ai']) assert.match(app.call('exportTable', 'Tech_Prefs', kind).error, /No such table to export/);
  const everything = ['Devices', 'Deleted_Devices', 'People', 'Former_People', 'Techs', 'Models'].map((t) => ['full', 'ai'].map((k) => app.call('exportTable', t, k).value.csv).join('\n')).join('\n')
    + app.call('exportLog', 'ai').value.csv + app.call('exportLog', 'full').value.csv + app.call('problemReport', { error: 'x' }).value.text;
  assert.doesNotMatch(everything, /a student name typed in Search/);
});

test('the tab is cut to its four columns, so it costs four cells a row like the schema says', () => {
  const app = makeApp({ as: ADMIN });
  assert.strictEqual(app.gas.book.getSheetByName('Tech_Prefs').getMaxColumns(), 4);
});

// Rule 36: a hide is the team's. It is a Audit_Hidden row, not a setting.
test('a hidden Audit finding is shared: the other technician sees it hidden, by whom, and can unhide it', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(TECH);
  app.call('savePrefs', MINE);
  assert.ok(app.call('hideFinding', 'idle:FXN51LR', 'on medical leave').value.ok);
  app.as(TECH2);
  const f = app.call('auditList', '').value.findings.find((x) => x.id === 'idle:FXN51LR');
  assert.strictEqual(f.hidden.by, TECH, 'the Hidden list shows who hid it');
  assert.ok(f.hidden.when);
  assert.ok(app.call('unhideFinding', 'idle:FXN51LR').value.ok, 'anyone can unhide');
  assert.strictEqual(app.call('auditList', '').value.findings.find((x) => x.id === 'idle:FXN51LR').hidden, null);
  assert.ok(!rows(app).some((x) => /idle|FXN51LR|hidden/i.test(x.key + x.value)), 'nothing about it in Tech_Prefs');
});
