// Round 2 architecture review M2. The District and Schools tabs are read at the start of every execution. A read that failed used to
// give the SAMPLE values and cache them for 10 minutes: every technician, the Google Admin drain and the nightly copies then ran on
// sample schools and sample district settings, and a District save made in that window wrote the samples over every setting it was
// not asked to change (the first Approve does one by itself). Now a failed read is tried again, then fails the call with a plain
// message; nothing is cached from it and nothing is saved on top of it. The samples stay for a tab with no rows (a fresh copy).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const MESSAGE = /could not be read just now \(Google Sheets did not answer\), so nothing was done\. Try again in a minute\./;

// Reads of the named tab fail until `heal()` (or for the next `times` reads when given), as "Service Spreadsheets timed out" would.
function breakTab(app, tab, times) {
  const book = app.book, orig = book.getSheetByName.bind(book);
  let left = times === undefined ? Infinity : times;
  book.getSheetByName = (name) => {
    if (name === tab && left > 0) { left--; throw new Error('Service Spreadsheets timed out while accessing document'); }
    return orig(name);
  };
  return { heal() { left = 0; }, reads() { return times === undefined ? null : times - left; } };
}
const rowsOf = (app, tab) => JSON.stringify(app.book.sheets.find((s) => s.name === tab).rows); // the tab as stored, whatever the reads do
const npsSpare = (app) => app.ctx.Core.getSchools().find((s) => s.code === 'NPS').roleOus.spare;

function fresh(as) {
  const app = makeApp({ as: as || ADMIN }).schools();
  app.ctx.Schools.forget();
  app.ctx.District.forget();
  return app;
}

test('one slow read is tried again and the call carries on, on the real schools', () => {
  const app = fresh();
  const want = npsSpare(app);
  assert.ok(want);
  const bad = breakTab(app, 'Schools', 1);
  app.newExecution();
  const r = app.call('searchList', '');
  assert.ok(!r.error, r.error);
  assert.strictEqual(npsSpare(app), want);
  assert.strictEqual(bad.reads(), 1);
  assert.ok(app.gas.state.slept.length >= 1, 'it waited before the second try');
});

test('a read that keeps failing fails the call with a message: it runs nothing, and the next call, once the tab answers, is on the real schools', () => {
  const app = fresh();
  const want = npsSpare(app);
  const dev = app.rows('Devices').find((d) => d.school === 'NPS' && d.person);
  const bad = breakTab(app, 'Schools');
  app.newExecution();
  const r = app.call('unassignDevice', dev.serial, {});
  assert.match(r.error, MESSAGE);
  assert.match(r.error, /^The Schools settings could not be read/);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === dev.serial).person, dev.person, 'nothing ran: the device is still assigned');
  // the minute after: another technician's page call, with the tab answering again
  bad.heal();
  app.newExecution();
  assert.ok(!app.call('searchList', '').error);
  assert.strictEqual(npsSpare(app), want, 'not 10 minutes on the sample schools');
  assert.strictEqual(app.gas.state.cache['school-settings-v1'] && JSON.parse(app.gas.state.cache['school-settings-v1']).source, 'tab', 'only what the tab said is remembered');
});

test('the same for the District tab: the call fails, nothing is cached, and the next call has every setting', () => {
  const app = fresh();
  app.district({ studentDigits: '7', alertEmails: 'alerts@nssk12.org', bigRun: '40' });
  app.ctx.District.forget();
  const bad = breakTab(app, 'District');
  app.newExecution();
  assert.match(app.call('googleAdminProgress').error, /^The District settings could not be read/);
  bad.heal();
  app.newExecution();
  assert.ok(!app.call('googleAdminProgress').error);
  const v = app.ctx.District.get().values;
  assert.deepStrictEqual([v.studentDigits, v.alertEmails, v.bigRun], ['7', 'alerts@nssk12.org', '40']);
});

test('a District save while the tab will not read fails and writes nothing; it never puts the samples over the settings', () => {
  const app = fresh();
  app.district({ studentDigits: '7', alertEmails: 'alerts@nssk12.org', bigRun: '40' });
  app.ctx.District.forget();
  app.newExecution();
  assert.ok(!app.call('googleAdminProgress').error); // the execution reads the tab fine, then Sheets stumbles during the save
  const before = rowsOf(app, 'District');
  const logs = app.rows('Log').length;
  const bad = breakTab(app, 'District');
  const r = app.call('saveDistrict', { failStop: '7' });
  assert.match(r.error, MESSAGE);
  assert.strictEqual(rowsOf(app, 'District'), before, 'the tab is as it was');
  assert.strictEqual(app.rows('Log').length, logs, 'no "Filled in the District tab" line');
  bad.heal();
  app.newExecution();
  const ok = app.call('saveDistrict', { failStop: '7' });
  assert.ok(!ok.error, ok.error);
  const v = app.ctx.District.get().values;
  assert.deepStrictEqual([v.studentDigits, v.alertEmails, v.bigRun, v.failStop], ['7', 'alerts@nssk12.org', '40', '7'], 'only the one setting changed');
});

test('a District save starts from the tab as it is now, not from what this execution read earlier (another admin saved in between)', () => {
  const app = fresh();
  app.district({ bigRun: '40' });
  app.ctx.District.forget();
  app.newExecution();
  assert.ok(!app.call('googleAdminProgress').error); // this execution has read bigRun = 40 ...
  const other = app.ctx.District.sample();
  Object.assign(other, { bigRun: '40', alertEmails: 'alerts@nssk12.org' });
  app.ctx.District.writeTab(other); // ... and another admin's save lands without clearing this execution's memory
  const r = app.call('saveDistrict', { failStop: '9' });
  assert.ok(!r.error, r.error);
  app.ctx.District.forget();
  const v = app.ctx.District.get().values;
  assert.deepStrictEqual([v.bigRun, v.alertEmails, v.failStop], ['40', 'alerts@nssk12.org', '9'], 'the other admin\'s change is still there');
});

test('a Schools save while the tab will not read fails and writes nothing', () => {
  const app = fresh();
  app.newExecution();
  const st = app.call('schoolsState').value;
  const list = JSON.parse(JSON.stringify(st.schools));
  list[0].name = 'Renamed';
  const before = rowsOf(app, 'Schools');
  const bad = breakTab(app, 'Schools');
  assert.match(app.call('saveSchools', list).error, MESSAGE);
  assert.strictEqual(rowsOf(app, 'Schools'), before);
  bad.heal();
  assert.ok(!app.call('saveSchools', list).error);
  assert.strictEqual(app.rows('Schools')[0].name, 'Renamed');
});

test('the page itself says so in its own words instead of failing blank', () => {
  const app = fresh();
  breakTab(app, 'District');
  app.newExecution();
  const page = app.ctx.doGet({ parameter: {} }).getContent();
  assert.match(page, /The District settings could not be read just now/);
  assert.doesNotMatch(page, /BOOT/);
});

test('a timed job whose run cannot read the settings does nothing and is run by the next heartbeat when they read again', () => {
  const app = fresh();
  app.newExecution();
  app.ctx.Jobs.start('copy-pdqDevices', { name: 'pdqDevices' });
  const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  const bad = breakTab(app, 'Schools');
  app.newExecution();
  const r = app.as(app.gas.state.owner).call('jobTick', { triggerUid: trig.getUniqueId() });
  assert.match(r.error, MESSAGE);
  assert.deepStrictEqual(app.gas.state.triggers.filter((t) => t.getHandlerFunction() === 'jobTick'), [trig], 'the heartbeat is untouched: it needs no trigger made for the retry');
  assert.strictEqual(app.ctx.Jobs.load('copy-pdqDevices').chunks, 0, 'no chunk ran');
  bad.heal();
  app.newExecution();
  assert.ok(!app.call('jobTick', { triggerUid: trig.getUniqueId() }).error);
  assert.ok(app.ctx.Jobs.load('copy-pdqDevices').chunks > 0);
});

test('the samples are still used for a tab with no rows (a fresh copy), and saving fills the tab', () => {
  const app = makeApp({ as: ADMIN });
  app.newExecution();
  assert.ok(!app.call('searchList', '').error);
  assert.strictEqual(npsSpare(app), '', 'sample schools: no role OU');
  assert.strictEqual(app.call('schoolsState').value.source, 'sample');
  assert.strictEqual(app.call('districtState').value.source, 'sample');
  assert.strictEqual(app.gas.state.cache['school-settings-v1'], undefined, 'a sample is not remembered: the tab may be filled in a minute');
  assert.strictEqual(app.call('saveDistrict', { failStop: '7' }).value.source, 'tab');
  assert.ok(app.rows('Log').some((l) => l['new'] === 'Filled in the District tab of the master record'));
});

test('Management → Status says which schools the call runs on: the tab, or the samples only while the tab is empty', () => {
  const app = fresh();
  app.newExecution();
  let s = app.call('status').value;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(s.schools)), { source: 'tab', tab: 'Schools', count: 5, refusal: '', ouCheck: { checked: false, ous: 0, problems: [] } });
  const empty = makeApp({ as: ADMIN });
  empty.newExecution();
  s = empty.call('status').value;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(s.schools)), { source: 'sample', tab: 'Schools', count: 5, refusal: '', ouCheck: { checked: false, ous: 0, problems: [] } });
});

test('a fault in starting the execution that is not one of our own messages reaches the page as a reference only', () => {
  const app = fresh();
  app.ctx.Schools.get = () => { throw new Error('Exception: Cannot convert "Max Chilton" to Date (cell 999123)'); };
  const r = app.call('searchList', '');
  assert.match(r.error, /^Something went wrong \(ref [a-p]{8}\)\.$/);
  assert.doesNotMatch(app.ctx.doGet({ parameter: {} }).getContent(), /Chilton|999123/);
});
