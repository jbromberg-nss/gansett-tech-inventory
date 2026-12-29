// A stuck page, a loop pasted into the console or a careless script must not fill the Log (a Sheet stops at 10 million cells) or burn
// the UrlFetch quota: one technician has an hourly ceiling on saves and Log rows, counted in the cache. The ceiling is far above real
// work, never applies to reads, admins' bulk functions, timed jobs or the Google Admin drain, and a failing cache lets the call through
// (review 2, security m3).
'use strict';

const assert = require('assert');
const { makeApp, runCopies, publicFunctions } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const OTHER = 'lmekies@nssk12.org';     // a technician at another school
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin
const AT = '2026-12-09T15:37:00.000Z';  // 10:37 am in New York

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  let clock = Date.parse(AT);
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms; };
  app.counts = () => Object.entries(app.gas.state.cache).filter(([k]) => /^rl:/.test(k));
  return app;
}
const serialsOf = (app, n) => app.rows('Devices').slice(0, n).map((d) => d.serial);

test('a loop of saves with 300 serials a call is stopped near the Log row limit, with a message that says what happened and when to try again', () => {
  const app = fresh();
  const limit = app.ctx.RateLimit.LOG_ROWS_PER_HOUR;
  const serials = serialsOf(app, 300), before = app.rows('Log').length;
  let calls = 0, refusal = '';
  while (!refusal && calls < 300) { const r = app.call('markSeen', serials, 'x'); calls++; refusal = r.error || ''; }
  const added = app.rows('Log').length - before;
  assert.ok(refusal, 'no call was ever refused');
  assert.ok(added >= limit && added < limit + 300, added + ' Log rows were added before the stop (limit ' + limit + ')');
  assert.match(refusal, /added more than 20,000 entries to the Log in this hour/);
  assert.match(refusal, /saving is paused for your account/);
  assert.match(refusal, /Searching and reading still work\. Try again after 11:00 am \(in 23 minutes\)\.$/);
});

test('a loop of saves or lookups is stopped at the call limit, before the Log is touched', () => {
  const app = fresh();
  app.ctx.RateLimit.WRITES_PER_HOUR = 10;
  let calls = 0, refusal = '';
  const before = app.rows('Log').length;
  while (!refusal && calls < 30) { const r = app.call('network', 'FXVM0SD'); calls++; refusal = r.error || ''; }
  assert.strictEqual(calls, 11, 'the 11th call is the first one refused');
  assert.match(refusal, /saved changes or asked other systems for more than 10 times in this hour/);
  assert.strictEqual(app.rows('Log').length, before);
});

test('a normal first day of school is nowhere near the limits: 300 assigns one at a time use a fraction of them', () => {
  const app = fresh();
  runCopies(app);
  const students = app.rows('People').filter((p) => p.role === 'student' && p.school === 'NPS');
  const spares = app.rows('Devices').filter((d) => d.role === 'spare' && d.school === 'NPS');
  const before = app.rows('Log').length, N = 40;
  for (let i = 0; i < N; i++) {
    const d = app.rows('Devices').find((x) => x.serial === spares[i % spares.length].serial);
    const r = app.call('assignDevice', d.serial, students[i % students.length].email, { seen: { [d.serial]: d.updated }, suspendedOk: true, schoolMove: 'keep', personalOk: true, others: 'spare' });
    assert.ok(!r.error && r.value.ok, 'assign ' + i + ': ' + (r.error || JSON.stringify(r.value).slice(0, 120)));
  }
  const rowsPer = (app.rows('Log').length - before) / N;
  const { WRITES_PER_HOUR, LOG_ROWS_PER_HOUR } = app.ctx.RateLimit;
  assert.ok(300 * rowsPer * 4 <= LOG_ROWS_PER_HOUR, '300 assigns write about ' + Math.round(300 * rowsPer) + ' Log rows; with room for bulk fixes the limit is ' + LOG_ROWS_PER_HOUR);
  assert.ok(300 * 4 <= WRITES_PER_HOUR);
  const mine = Object.fromEntries(app.counts());
  assert.strictEqual(Object.values(mine).length, 2);
  assert.ok(Object.values(mine).every((v) => Number(v) > 0));
});

test('reading is never refused, even for a technician who is at a limit', () => {
  const app = fresh();
  app.ctx.RateLimit.WRITES_PER_HOUR = 1;
  assert.ok(app.call('markSeen', serialsOf(app, 2), '').value.ok);
  assert.match(app.call('markSeen', serialsOf(app, 2), '').error, /saving is paused/);
  ['searchList', 'auditList', 'lookup', 'logList', 'devicePage', 'askFirst', 'calendarState'].forEach((fn) => {
    const args = { searchList: [''], auditList: [''], lookup: ['FXVM0SD'], logList: [50, ''], devicePage: ['FXVM0SD'], askFirst: ['assignDevice', ['FXVM0SD', 'aalbon34@nssk12.org', {}]], calendarState: [''] }[fn];
    const r = app.call(fn, ...args);
    assert.ok(!r.error, fn + ' was refused: ' + r.error);
  });
});

test('each technician has their own count: one at the limit does not stop another', () => {
  const app = fresh();
  app.ctx.RateLimit.WRITES_PER_HOUR = 2;
  app.call('markSeen', serialsOf(app, 1), ''); app.call('markSeen', serialsOf(app, 1), '');
  assert.match(app.call('markSeen', serialsOf(app, 1), '').error, /saving is paused/);
  app.as(OTHER);
  assert.ok(app.call('markSeen', serialsOf(app, 1), '').value.ok);
});

test('the limit starts again in the next clock hour', () => {
  const app = fresh();
  app.ctx.RateLimit.WRITES_PER_HOUR = 1;
  app.call('markSeen', serialsOf(app, 1), '');
  assert.match(app.call('markSeen', serialsOf(app, 1), '').error, /Try again after 11:00 am/);
  app.tick(23 * 60 * 1000); // 11:00
  assert.ok(app.call('markSeen', serialsOf(app, 1), '').value.ok);
});

test('the first refusal of a technician in an hour writes one Debug_Log line with no name in it; the rest write none', () => {
  const app = fresh();
  app.ctx.RateLimit.WRITES_PER_HOUR = 1;
  app.call('markSeen', serialsOf(app, 1), '');
  const lines = () => app.rows('Debug_Log').filter((r) => /hourly limit/.test(r.message));
  for (let i = 0; i < 5; i++) app.call('markSeen', serialsOf(app, 1), '');
  assert.strictEqual(lines().length, 1);
  const line = lines()[0];
  assert.deepStrictEqual([line.level, line.where], ['warn', 'markSeen']);
  assert.ok(!/@|\bT-[A-Z2-9]{5}\b|Stella|Andrea/.test(line.message), line.message);
  assert.match(line.message, /saves and lookups 1 of 1, Log rows \d+ of 20,000/);
  app.tick(30 * 60 * 1000); // the next hour: a new count, and a new first refusal
  app.call('markSeen', serialsOf(app, 1), '');
  app.call('markSeen', serialsOf(app, 1), '');
  assert.strictEqual(lines().length, 2);
});

test('a cache that fails lets every call through', () => {
  const app = fresh();
  app.ctx.RateLimit.WRITES_PER_HOUR = 1;
  app.ctx.CacheService.getScriptCache = () => { throw new Error('cache is down'); };
  for (let i = 0; i < 4; i++) assert.ok(app.call('markSeen', serialsOf(app, 1), '').value.ok);
});

test('admin-only bulk functions, timed jobs and the Google Admin drain are never counted', () => {
  const app = fresh(ADMIN);
  runCopies(app);
  app.ctx.RateLimit.WRITES_PER_HOUR = 1;
  app.ctx.RateLimit.LOG_ROWS_PER_HOUR = 1;
  // An admin's bulk run bigger than the District setting queues its Google Admin writes; the timed job drains them.
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  const list = app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, 30).map((d) => d.serial);
  const run = app.call('runBulk', 'unassign', '', list.join(' '));
  assert.ok(run.value && run.value.ok, run.error || run.value.message);
  const small = app.call('runBulk', 'room', 'Room 9', list.slice(0, 3).join(' '));
  assert.ok(small.value && small.value.ok, small.error);
  assert.ok(app.rows('Waiting').length > 0 && app.ctx.Jobs.running().some((j) => j.name === 'gadmin-drain'));
  for (let i = 0; i < 60 && app.ctx.Jobs.running().length; i++) {
    const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
    if (!trig) break;
    assert.ok(!app.call('jobTick', { triggerUid: trig.getUniqueId() }).error);
  }
  assert.strictEqual(app.rows('Waiting').length, 0, 'the drain wrote everything');
  assert.ok(app.rows('Log').length > 60, 'a lot was logged');
  assert.deepStrictEqual(app.counts(), [], 'nothing of this was counted');
});

test('every call the limit leaves free is a technician call of the page, and a function nobody named is counted', () => {
  const app = fresh();
  const names = publicFunctions(app.ctx);
  const code = require('fs').readFileSync(require('path').join(__dirname, '../apps-script/Code.js'), 'utf8');
  Object.keys(app.ctx.RateLimit.FREE).forEach((fn) => {
    assert.ok(names.includes(fn), 'RateLimit.FREE (RateLimit.js) names ' + fn + ', which is not a page function: remove it from the list');
    assert.ok(new RegExp("serve_\\('tech', '" + fn + "'").test(code), 'RateLimit.FREE (RateLimit.js) names ' + fn + ', which is not at the tech level: remove it from the list');
  });
  // every technician call that saves something or asks another system counts
  ['savePrefs', 'assignDevice', 'unassignDevice', 'triangleSwap', 'swapDevices', 'swapOut', 'setNumber', 'setRole', 'editDevice', 'fillDevice', 'setDeviceNotes',
    'deleteDevice', 'undeleteDevice', 'addDevice', 'undoTransaction', 'batchFix', 'resyncDevice', 'resyncDevices', 'markSeen', 'hideFinding', 'hideForDevice',
    'hideForPerson', 'unhideFinding', 'setFlag', 'clearFlag', 'addManualUser', 'refreshUsers', 'exportLog', 'saveCalendar', 'calendarStep', 'checkWarranty',
    'network', 'merakiClient', 'googleHolds'].forEach((fn) => assert.strictEqual(app.ctx.RateLimit.counts(fn), true, fn + ' should count toward the hourly limit'));
  assert.strictEqual(app.ctx.RateLimit.counts('searchList'), false);
  assert.strictEqual(app.ctx.RateLimit.counts('aFunctionAddedLater'), true, 'a page function nobody has named is counted');
});
