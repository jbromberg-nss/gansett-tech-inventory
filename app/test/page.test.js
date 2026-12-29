// doGet, the start-up data and the URL lookup parameter.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const TECH = 'astella@nssk12.org';
const boot = (html) => JSON.parse(/var BOOT = (.*?);<\/script>/.exec(html)[1]);

test('doGet serves Index with the tech and the fake-services flag', () => {
  const app = makeApp({ as: TECH });
  const out = app.ctx.doGet({ parameter: {} });
  assert.strictEqual(out.getTitle(), '’Gansett Tech Inventory');
  const b = boot(out.getContent());
  assert.deepStrictEqual(b.tech, { email: TECH, admin: false, homeSchools: ['NPS'], batch: ['mine', 'move'] });
  assert.strictEqual(b.services, 'fake');
  assert.strictEqual(b.q, '');
});

test('?q= carries a lookup into the page, escaped and capped', () => {
  const app = makeApp({ as: TECH });
  assert.strictEqual(boot(app.ctx.doGet({ parameter: { q: ' FXVM0SD ' } }).getContent()).q, 'FXVM0SD');
  const html = app.ctx.doGet({ parameter: { q: '</script><script>alert(1)</script>' + 'x'.repeat(200) } }).getContent();
  assert.doesNotMatch(html.slice(html.indexOf('var BOOT')), /<\/script><script>alert/);
  assert.strictEqual(boot(html).q.length, 100);
});

test('the lookup parameter is not one Apps Script reserves (c, sid)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Code.js'), 'utf8');
  assert.doesNotMatch(src, /parameter\.(c|sid)\b/);
});

test('XFrameOptionsMode stays at its default', () => {
  const app = makeApp({ as: TECH });
  assert.strictEqual(app.ctx.doGet({ parameter: {} }).xframeCalls, 0);
});

test('lookup returns the record, what the tool would write, and the live GAdmin view', () => {
  const app = makeApp({ as: TECH });
  const r = app.call('lookup', 'FXVM0SD').value;
  assert.strictEqual(r.devices.length, 1);
  const d = r.devices[0];
  assert.strictEqual(d.person.email, 'aalbon34@nssk12.org');
  assert.strictEqual(d.expected.ou, '/NPS/Students/2034');
  assert.strictEqual(d.expected.annotatedLocation, 'NPS (5th)');
  assert.match(d.expected.annotatedUser, /^Alexander Albon \(5\) 999850 aalbon34@nssk12\.org$/);
  assert.strictEqual(d.live.system, 'GAdmin');
  assert.strictEqual(d.live.ou, '/NPS/Students/2034');
});

test('lookup by email finds the person and their devices; Windows devices show PDQ', () => {
  const app = makeApp({ as: TECH });
  const r = app.call('lookup', 'twolff@nssk12.org').value;
  assert.strictEqual(r.people.length, 1);
  assert.ok(r.devices.some((d) => d.serial === 'FXAQMQL'));
  const w = app.call('lookup', 'FXAQMQL').value.devices[0];
  assert.strictEqual(w.live.system, 'PDQ');
  assert.strictEqual(w.live.hostname, 'NHS3450-TWOLFF');
});
