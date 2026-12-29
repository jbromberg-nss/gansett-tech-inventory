// Words on the page that the page review (second round) found misleading, and what the page must not claim or contain.
// Source checks on Index.html; the browser self-test shows the screens.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');

test('the About page claims nothing the tool does not do: no repair tracking, no Audit keyboard shortcuts', () => {
  assert.doesNotMatch(html, /Repair tracking/);
  assert.doesNotMatch(html, /Back from repair/);
  assert.doesNotMatch(html, /Keyboard shortcuts in Audit/);
});

test('no district value in the page: the technician dialog\'s example address takes its domain from the signed-in technician', () => {
  assert.doesNotMatch(html, /name@[a-z0-9-]+\.(org|com|net|edu|k12)/i);
  assert.match(html, /placeholder="name@' \+ esc\(\(BOOT\.tech\.email\.split\('@'\)\[1\]/);
});

test('a device page says what the tool will do in words a technician uses', () => {
  // A change writes only the Google fields it touches, so a differing value is not "will change": it stays until its Audit finding is settled.
  assert.match(html, /'differs: see its Audit finding' : 'empty: see its Audit finding'/);
  assert.doesNotMatch(html, /will be filled in|are written on the next change to this device/);
  assert.match(html, /A change to this device writes only the Google Admin fields it touches/);
  assert.match(html, /queued: the tool will write it/, 'a field the tool has queued is not called a difference');
  assert.doesNotMatch(html, />' \+ \(have \? 'differs' : 'unset'\)/);
  assert.match(html, /<h3>Google Admin <span class="src">/);
  assert.match(html, /<dt>Updates end<\/dt>/);
  assert.match(html, /<h3>’Gansett record <span class="src">/);
  assert.match(html, /No Google Admin record for this serial\./);
  assert.match(html, /Update them in Google Admin now<\/button>/);
  assert.doesNotMatch(html, /Write them now…/);
  assert.match(html, /did not work: this list may be a day old/);
  assert.match(html, /Removed from the list again \(this change added it, so Undo takes it back out\)/);
  assert.match(html, /Can\\u2019t check yet/);
});

test('the Log\'s count column is "Changed" and lists the field names, not a bare number', () => {
  assert.match(html, /label: 'Changed', sv: function \(t\) \{ return t\.fieldNames; \}/);
  assert.match(html, /t\.fieldNames = t\.rows\.map\(logField\)/);
  assert.doesNotMatch(html, /label: 'Fields'/);
});

test('what a mouse can open, the keyboard can: Audit marks and Log rows take focus and open with Enter or Space; dialogs that had no way out have a Close button', () => {
  assert.match(html, /role="button" tabindex="0" data-aico=/);
  assert.match(html, /class="tx" tabindex="0" aria-expanded="/);
  assert.match(html, /\(ev\.key === 'Enter' \|\| ev\.key === ' '\) && ev\.target\.matches && ev\.target\.matches\('\[data-aico\], tr\[data-tx\]'\)/);
  for (const id of ['hv', 'cp', 'shelfList']) assert.ok(html.includes('id="' + id + '"'), id);
  assert.match(html, /id="no">Close<\/button><\/div>', function \(m, close\) \{\s*m\.querySelector\('#no'\)\.onclick = close;\s*var box = m\.querySelector\('#hv'\)/);
  assert.match(html, /id="shelfNo">Close<\/button>/);
  assert.match(html, /<button class="btn pri" id="cp">Copy<\/button><button class="btn" id="no">Close<\/button>/);
  assert.match(html, /<button class="btn pri" id="ok">Save<\/button><button class="btn" id="no">Close<\/button>/, 'the technician dialog');
});

test('code nothing calls is gone: listRowOf, the second plural(), the Audit level and Show-hidden state, S.busy, the orphan doc comments', () => {
  assert.doesNotMatch(html, /function listRowOf/);
  assert.strictEqual((html.match(/function plural\(/g) || []).length, 1);
  assert.doesNotMatch(html, /auditLevel|showHidden|S\.busy\b|pending: null, busy: false/);
  assert.doesNotMatch(html, /The questions of a delete \(rules 55, 57\), for every delete that goes through the page/);
  for (const cls of ['skel-line', 'subtabs', 'va-res']) assert.ok(!html.includes('.' + cls), cls + ' has no markup');
});
