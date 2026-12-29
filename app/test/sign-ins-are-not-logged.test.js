// The Log does not record sign-ins (T80, ADR-0005 rule 79): it records changes, Management changes included. Opening the page,
// being refused, searching and reading write nothing to the Log tab; and no code that writes the Log names a sign-in.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const SRC = path.join(__dirname, '..', 'apps-script');

test('signing in, opening every page, searching and reading add no row to the Log; a refused sign-in is not logged either', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const log = () => app.rows('Log').length;
  const start = log();
  for (const who of [ADMIN, TECH]) {
    app.as(who);
    assert.match(app.ctx.doGet({ parameter: {} }).getContent(), /var BOOT/, 'signed in');
    ['searchList', 'logList', 'auditList', 'modelList', 'usersStatus'].forEach((fn) => assert.ok(!app.call(fn, 'NPS').error, fn));
    app.call('devicePage', 'FXVM0SD');
    app.call('personPage', 'aalbon34@nssk12.org');
    app.call('lookup', 'albon');
  }
  ['status', 'districtState', 'archiveState', 'importFiles', 'summerState'].forEach((fn) => { app.as(ADMIN); assert.ok(!app.call(fn).error, fn); });
  // refused: a staff member who is not a technician, a student, nobody
  for (const who of ['chorner@nssk12.org', 'mchilton33@nssk12.org', '', 'someone@example.com']) {
    app.as(who);
    assert.match(app.ctx.doGet({ parameter: {} }).getContent(), /Not signed in as a tech/);
    assert.match(app.call('logList').error, /Not signed in as a tech/);
  }
  assert.strictEqual(log(), start, 'no sign-in, page view or refusal wrote a Log row');
  assert.strictEqual(log(), 0);
});

test('every place that writes a Log row is known, and none of them names a sign-in', () => {
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.js'));
  const appenders = files.filter((f) => /tab: 'Log'/.test(fs.readFileSync(path.join(SRC, f), 'utf8')) && !/Test|Fake/.test(f)).sort();
  // Store.tx().log (Store.js), the GAdmin log lines (Actions.js), the imported-file line (Import.js), Remove old Log rows' delete (LogSize.js), and the Waiting queue's drain results (GAdminQueue.js).
  // A new writer must be added here after checking that it logs a change and not a sign-in.
  assert.deepStrictEqual(appenders, ['Actions.js', 'GAdminQueue.js', 'Import.js', 'LogSize.js', 'Store.js']);
  const words = /sign[ -]?in|signed in|sign[ -]?on|log[ -]?in\b|logged in|login|session|authenticat|opened the page|page (view|open)/i;
  const hits = [];
  files.forEach((f) => {
    fs.readFileSync(path.join(SRC, f), 'utf8').split('\n').forEach((line, i) => {
      if (!/Store\.tx\(|tx\.log\(|\.log\(\{|field: '|action: '|tab: 'Log'/.test(line)) return;
      const literals = line.match(/'(?:[^'\\]|\\.)*'/g) || [];
      literals.forEach((l) => { if (words.test(l)) hits.push(f + ':' + (i + 1) + ' ' + l); });
    });
  });
  assert.deepStrictEqual(hits, [], 'a Log writer names a sign-in');
});

test('the Gate and the page start (the only places that see who signs in) never call a Log writer', () => {
  const gate = fs.readFileSync(path.join(SRC, 'Gate.js'), 'utf8');
  assert.ok(!/Store\.(tx|commit)\(|\.log\(/.test(gate), 'Gate.js writes nothing');
  const code = fs.readFileSync(path.join(SRC, 'Code.js'), 'utf8');
  const doGet = code.slice(code.indexOf('function doGetOne_'), code.indexOf('// --- tech: own settings'));
  assert.ok(!/Store\.(tx|commit)\(|\.log\(/.test(doGet), 'doGet writes nothing');
});
