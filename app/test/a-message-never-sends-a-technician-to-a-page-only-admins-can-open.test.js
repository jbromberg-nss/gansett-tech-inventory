// Review 4 (use), minor 2 (and 1, 3, 8, 13, 14, 15): a technician cannot open Management, so a message shown to one names who to ask instead.
// "Saved. Google Admin waits for an admin's approval (1 device): Management → Status." sent every technician of the approval week to a page
// that answers "Only admins can do that". The same words are kept for an admin. And the device card says why a write waits.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const page = fs.readFileSync(path.join(__dirname, '../apps-script/Index.html'), 'utf8');

function week(as, approval) {
  const app = runCopies(makeApp({ as }));
  app.schools();
  app.district({ needApproval: approval === false ? 'no' : 'yes' });
  return app;
}
const spare = (app) => app.call('searchList', 'NPS').value.devices.find((d) => d.role === 'spare' && !d.person);

test('a technician in the approval week is told to ask an admin; an admin is sent to Management → Status', () => {
  const t = week(TECH);
  const r = t.call('assignDevice', spare(t).serial, 'mchilton33@nssk12.org', {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.message, /Google Admin waits for an admin\u2019s approval \(1 device\): ask an admin\.$/);
  assert.ok(!/Management/.test(r.message), r.message);
  const a = week(ADMIN);
  const q = a.call('assignDevice', spare(a).serial, 'mchilton33@nssk12.org', {}).value;
  assert.match(q.message, /\(1 device\): Management \u2192 Status\.$/);
});

test('the device card says why a write waits: the approval week is not "writes are off"', () => {
  const app = week(TECH);
  const s = spare(app).serial;
  assert.ok(app.call('assignDevice', s, 'mchilton33@nssk12.org', {}).value.ok);
  const d = app.call('devicePage', s).value;
  assert.strictEqual(d.waiting, true);
  assert.strictEqual(d.waitWhy, 'approval');
  assert.ok(!/waits: writes are off\.<\/p>' : ''\)/.test(page) && /d\.waitWhy === 'approval'/.test(page), 'the page reads the reason');
  app.as(ADMIN);
  app.call('setGAdminWrites', false, 'testing');
  assert.strictEqual(app.call('devicePage', s).value.waitWhy, 'off');
});

test('the refused-write message asks Gate where to send the person, and Gate answers by role', () => {
  const app = week(TECH, false);
  const text = fs.readFileSync(path.join(__dirname, '../apps-script/Actions.js'), 'utf8');
  assert.ok(/in the queue \(' \+ Gate\.statusPlace\(\) \+ '\)/.test(text), 'the refused-write message asks Gate');
  assert.strictEqual(app.ctx.Gate.statusPlace(), 'ask an admin');
  app.as(ADMIN);
  assert.strictEqual(app.ctx.Gate.statusPlace(), 'Management \u2192 Status');
});

test('Search names which copy is old, and says nothing for a copy that has not run yet', () => {
  const app = runCopies(makeApp({ as: TECH }));
  const list = app.call('searchList', 'NPS').value;
  assert.ok(list.copies.every((c) => c.label && 'state' in c));
  assert.ok(/c\.lastGood && \(c\.stale \|\| c\.state === 'failed'\)/.test(page), 'a copy that never ran is not "failed last night"');
  assert.ok(!/Last night\\u2019s update from Google Admin failed/.test(page));
});

test('the first Log row of a new copy is a Setting, like an admin\'s Add a technician: it has no Undo that can undo nothing', () => {
  const app = makeApp({ seed: false, heartbeat: false, props: { SERVICES: 'fake', FIRST_ADMIN: ADMIN } });
  app.as(app.gas.state.owner);
  app.call('setupSheet');
  const first = app.rows('Log')[0];
  assert.strictEqual(first.action, 'Add technician');
  assert.strictEqual(first.system, 'Setting');
  app.as(ADMIN);
  assert.ok(/t\.undo = \(t\.rows\[0\]\.system !== 'Setting'/.test(page), 'the page offers an Undo only on a row that is not a Setting');
});

test('installTriggers says one minute, not "1 minutes"', () => {
  const app = makeApp({ as: 'gti-tool@nssk12.org' });
  const said = app.call('installTriggers').value;
  assert.ok(/timed jobs every (minute|\d+ minutes)$/.test(said), said);
  assert.ok(!/every 1 minutes/.test(said));
});
