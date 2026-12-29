// The device card and the Undo preview say why a write waits: an admin's approval, the writes switch, or its turn in the queue (not "writes are off"
// for every waiting device, which is false in the approval week). The page's long-call list covers the bulk runs that write in rounds.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { fresh, assigned } = require('./writes-helpers');

const APPROVAL = { needApproval: 'yes', liveFrom: '2026-12-08' };
const page = fs.readFileSync(path.join(__dirname, '../apps-script/Index.html'), 'utf8');

test('the device page says the write waits for approval in the approval week, and that writes are off when the switch is off', () => {
  const app = fresh(APPROVAL);
  const [a, b] = assigned(app, 2).map((d) => d.serial);
  app.ok('unassignDevice', a, {});
  let v = app.ok('devicePage', a);
  assert.strictEqual(v.waiting, true);
  assert.strictEqual(v.waitWhy, 'approval');
  const off = fresh();
  const c = assigned(off, 1)[0].serial;
  off.ok('setGAdminWrites', false, 'test');
  off.ok('unassignDevice', c, {});
  assert.strictEqual(off.ok('devicePage', c).waitWhy, 'off');
  assert.strictEqual(app.ok('devicePage', b).waitWhy, '', 'nothing waits for a device with no row');
});

test('the Undo preview names the reason a write of the Undo would wait', () => {
  const app = fresh(APPROVAL);
  const s = assigned(app, 1)[0].serial;
  const tx = app.ok('unassignDevice', s, {}).txId;
  const p = app.ok('undoPreview', tx);
  assert.strictEqual(p.waitWhy, 'approval');
  assert.strictEqual(p.writesOn, false);
  assert.match(page, /p\.waitWhy === 'approval' \? ' after an admin approves it'/);
});

test('the page waits as long as a bulk run needs: runBulk, batchFix and resyncDevices are on its long-call list', () => {
  const m = /var LONG_JOBS = \{([^}]*)\}/.exec(page);
  assert.ok(m, 'the list is there');
  ['runBulk', 'batchFix', 'resyncDevices'].forEach((f) => assert.ok(new RegExp('\\b' + f + ': 1').test(m[1]), f + ' is a long call'));
});
