// What the page says when a multi-part bulk run stops, and when it reloads the Audit. The page is one inline script, so these
// tests cut the pure functions out of Index.html and run them; the browser self-test (preview/selftest.js) clicks through the rest.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');

// One top-level function of the page script, by name: from "  function name(" to the next line that is exactly "  }".
function cut(name) {
  const m = new RegExp('\\n  function ' + name + '\\([\\s\\S]*?\\n  }\\n').exec(html);
  assert.ok(m, 'Index.html has no function ' + name);
  return m[0];
}
const page = {};
vm.runInNewContext('var OFFLINE = /NetworkError|HTTP 0|Failed to fetch|Load failed/i;' + cut('bulkStopNote') + cut('outcomeUnknown') + cut('bulkOutcomeUnknown') + '; this.bulkStopNote = bulkStopNote; this.bulkOutcomeUnknown = bulkOutcomeUnknown;', page);

test('a run the server refused says nothing of that run changed, and what the runs before it did', () => {
  assert.strictEqual(page.bulkStopNote(1, 3, 'Busy: another change is being saved. Try again.', false),
    'Stopped at run 1 of 3: Busy: another change is being saved. Try again. Nothing was changed.');
  assert.strictEqual(page.bulkStopNote(2, 3, 'Simulated outage', false), 'Stopped at run 2 of 3: Simulated outage. Run 1 is done and has its own Undo in the Log; no copy after was made.');
  assert.match(page.bulkStopNote(3, 3, 'x', false), /Runs 1 to 2 are done and each has its own Undo/);
});

test('a run that timed out is not "Nothing was changed": the runs before it are saved, that run may be, and Write the record to Google Admin repairs the rest', () => {
  const first = page.bulkStopNote(1, 4, 'No answer from the server. Try again.', true);
  assert.doesNotMatch(first, /Nothing was changed/);
  assert.match(first, /Run 1 may be saved too/);
  assert.match(first, /Write the record to Google Admin/);
  assert.match(first, /Bulk actions/);
  assert.match(first, /behind/);
  const later = page.bulkStopNote(3, 4, 'No answer from the server. Try again.', true);
  assert.match(later, /Runs 1 to 2 are saved and each has its own Undo in the Log/);
  assert.match(later, /Run 3 may be saved too/);
  assert.match(later, /Write the record to Google Admin/);
  assert.match(page.bulkStopNote(2, 4, 'x', true), /Run 1 is saved and has its own Undo in the Log\. Run 2 may be saved too/);
});

test('the page\'s own timeout, a dropped connection and the server\'s "something went wrong" reference are outcomes the page cannot know', () => {
  assert.strictEqual(page.bulkOutcomeUnknown({ timeout: true, message: 'No answer from the server. Try again.' }), true);
  assert.strictEqual(page.bulkOutcomeUnknown({ message: 'Something went wrong (ref abcdefgh).' }), true);
  assert.strictEqual(page.bulkOutcomeUnknown({ name: 'NetworkError', message: 'NetworkError: Connection failure due to HTTP 0' }), true, 'the server may have saved the run and lost only its answer');
  assert.strictEqual(page.bulkOutcomeUnknown({ message: 'Busy: another change is being saved. Try again.' }), false);
  assert.strictEqual(page.bulkOutcomeUnknown(new Error('Simulated outage')), false);
  assert.strictEqual(page.bulkOutcomeUnknown(null), false);
});

test('the page marks its own timeout so a multi-part run can tell it from a refusal', () => {
  assert.match(html, /e\.timeout = true;/);
  assert.match(html, /stopAt\(n, \(e && e\.message\) \|\| String\(e\), bulkOutcomeUnknown\(e\)\)/);
});

// --- the Audit is not recomputed after every change (review H2) ---------------------------------------

test('a change reloads the Audit only while its tab is open; otherwise the Audit is marked out of date and read again when Search or Audit is opened', () => {
  const refresh = cut('refresh');
  assert.match(refresh, /if \(S\.tab === 'audit'\) loadAudit\(\); else S\.auditStale = true;/);
  assert.doesNotMatch(refresh, /loadAudit\(true\)/, 'Search no longer loads the Audit after each change');
  const marks = cut('loadMarks');
  assert.match(marks, /\(S\.audit && !\(force && S\.auditStale\)\)/);
  assert.match(html, /S\.audit = a; S\.auditIx = null; S\.auditStale = false;/);
  assert.match(html, /if \(S\.tab === 'search'\) \{ if \(!S\.list\) loadList\(\)\.then\(function \(\) \{ loadMarks\(true\); \}\); else loadMarks\(true\); \}/);
  // the list's own reload asks to force only while the list is on screen, so a change made on a device page reloads the Audit once the
  // technician is back on the list, not before
  assert.match(cut('loadList'), /loadMarks\(S\.tab === 'search' && !S\.view\);/);
  assert.match(html, /\[data-back\]'\)\) \{ flushPending\(\); S\.view = null; render\(\); if \(S\.tab === 'search'\) loadMarks\(true\); return; \}/);
});
