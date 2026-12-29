// An error the page call throws is written to the execution log (appsscript.json: exceptionLogging STACKDRIVER), and Claude may read that
// log. Text that was not written by the tool (a file's name, the words in a pasted file, a name the page sent) therefore stays out of
// every message a page call throws and out of every log line (review 2, m7). F1 data only.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const FILE = 'Max Chilton loaner swap.csv';

function seen(app) { return app.captured.lines.concat(app.captured.errors).join('\n'); }

test('a file too big to import, or one Drive cannot read, is named "That file" in the error, never by its name', () => {
  const app = makeApp({ as: ADMIN });
  const folder = app.gas.state.drive.root.getFoldersByName('Docs').next().getFoldersByName('tech-inventory-imports').next();
  const big = folder.createFile(FILE, 'x'.repeat(app.ctx.Import.MAX_BYTES + 10), 'text/csv');
  const r = app.call('importFileText', big.getId());
  assert.match(r.error, /^That file is over \d+ MB\. Split it\.$/);
  const sheet = folder.createFile('Pat Demo roster', '', 'application/vnd.google-apps.spreadsheet');
  app.ctx.FakeControl.fail({ system: 'drive', method: 'readTable', status: 500 });
  assert.match(app.call('importFileText', sheet.getId()).error, /^That file could not be read as a Google Sheet \(Drive answered 500\)/);
  assert.ok(!/Max|Chilton|Pat Demo/.test(seen(app)), 'no part of a file name was thrown or logged');
});

test('a calendar file that is refused quotes its own words only as their shape, so a name in it never reaches a thrown error', () => {
  const app = makeApp({ as: ADMIN });
  const bad = app.call('saveCalendar', 'date,Max Chilton,kind\n2026-09-08,,first-day,First day,');
  assert.match(bad.error, /This file starts with “<text \d+ chars: \d+ letters/);
  const kind = app.call('saveCalendar', 'date,end,kind,name,school\n2026-09-08,,Max Chilton,First day,\n2026-09-09,2026-13-45,no-school,Bad date,');
  assert.match(kind.error, /the kind “<text 11 chars: 10 letters, 0 digits, 1 spaces>” is not one of/);
  assert.match(kind.error, /“2026-13-45”/, 'a date or number stays readable');
  assert.ok(!/Max|Chilton/.test(bad.error + kind.error + seen(app)));
});

test('a job name the page sent is not echoed in the error', () => {
  const app = makeApp({ as: ADMIN });
  assert.strictEqual(app.call('jobCancel', 'Max Chilton').error, 'No such job.');
  assert.ok(!/Max|Chilton/.test(seen(app)));
});
