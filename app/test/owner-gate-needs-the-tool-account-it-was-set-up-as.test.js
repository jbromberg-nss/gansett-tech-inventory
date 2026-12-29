// The owner level ("the signed-in user is the effective user") holds only while the web app is deployed "Execute as: Me". Deployed as
// "User accessing the web app" the two are the same person for every caller. setupSheet therefore pins the tool account in OWNER_EMAIL,
// the owner level needs that account, and the page and every call refuse to run while the web app runs as anyone else (review 2, m2).
// The fake models the wrong deployment by making the effective user the signed-in person (gas.state.owner).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

test('setupSheet pins the tool account it ran as, and a second run never moves the pin', () => {
  const app = makeApp({ as: ADMIN });
  const tool = app.gas.state.owner;
  assert.strictEqual(app.ctx.Settings.get('OWNER_EMAIL'), tool, 'the seed ran setupSheet as the tool account');
  app.ctx.Settings.set('OWNER_EMAIL', 'older-tool-account@nssk12.org');
  app.as(tool);
  assert.match(app.call('setupSheet').error, /delete(s)? the OWNER_EMAIL Script Property/, 'the pinned account is not this one: refused, with what to do');
  assert.strictEqual(app.ctx.Settings.get('OWNER_EMAIL'), 'older-tool-account@nssk12.org');
  app.ctx.Settings.set('OWNER_EMAIL', '');
  assert.ok(app.call('setupSheet').value, 'with the property deleted the new tool account sets up again');
  assert.strictEqual(app.ctx.Settings.get('OWNER_EMAIL'), tool);
});

test('deployed to run as the visitor, a technician cannot run the owner functions, and no page call runs at all', () => {
  const app = makeApp({ as: TECH });
  app.gas.state.owner = TECH; // "Execute as: User accessing the web app"
  ['installTriggers', 'setupSheet', 'roleTest'].forEach((fn) => assert.match(app.call(fn).error, /not running as the tool account it was set up with/, fn));
  assert.strictEqual(app.rows('Debug_Log').filter((r) => /web app runs as someone else/.test(r.message)).length > 0, true, 'the refusal is logged without a name');
  assert.match(app.call('searchList', '').error, /closed/, 'an ordinary page call is refused too');
  assert.strictEqual(app.gas.state.triggers.filter((t) => t.getHandlerFunction() === 'nightly').length, 0, 'nothing was installed');
  app.as(ADMIN);
  app.gas.state.owner = ADMIN;
  assert.match(app.call('installTriggers').error, /not running as the tool account/, 'an admin who happens to be the effective user is no owner either');
});

test('the page itself says why it is closed, in plain words, when the web app runs as someone else', () => {
  const app = makeApp({ as: TECH });
  const open = app.ctx.doGet({ parameter: {} }).getContent();
  assert.ok(/var BOOT = /.test(open), 'the normal deployment opens the page');
  app.gas.state.owner = TECH;
  const shut = app.ctx.doGet({ parameter: {} }).getContent();
  assert.ok(!/var BOOT = /.test(shut));
  assert.match(shut, /not running as the tool account it was set up with/);
  assert.match(shut, /Execute as: Me/);
});

test('with the right deployment nothing changes: the tool account runs the owner functions, technicians cannot', () => {
  const app = makeApp({ as: TECH });
  assert.match(app.call('installTriggers').error, /Only the tool account/);
  app.as(app.gas.state.owner);
  assert.ok(app.call('installTriggers').value);
  assert.ok(app.as(TECH).call('searchList', '').value);
});

test('a copy that was never set up has no pin yet, and the owner level keeps its old rule there', () => {
  const app = makeApp({ seed: false, as: TECH });
  assert.strictEqual(app.ctx.Settings.get('OWNER_EMAIL'), '');
  assert.strictEqual(app.ctx.Gate.deploymentProblem(), '');
  assert.match(app.call('setupSheet').error, /Only the tool account/);
});
