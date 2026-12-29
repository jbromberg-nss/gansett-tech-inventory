// A tab left open across a new deployment keeps calling a server it may no longer match. The page carries the id of the build that served it
// (BOOT.build) and asks serverBuild; the id is a hash of the page's own text, so nobody has to bump it (review 2, page M6; Build.js).
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp } = require('../local/app');
const { APP_DIR } = require('../local/gas-fakes');

const TECH = 'astella@nssk12.org';
const boot = (app) => JSON.parse(/var BOOT = (.*?);<\/script>/.exec(app.ctx.doGet({ parameter: {} }).getContent())[1].replace(/\\u003c/g, '<'));

test('the page is given the id of its build, 16 hex digits, the same for every technician and every load', () => {
  const app = makeApp({ as: TECH });
  const id = boot(app).build;
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.strictEqual(boot(app).build, id);
  assert.strictEqual(app.ctx.Build.id(), id);
  app.as('sdomenicali@nssk12.org');
  assert.strictEqual(boot(app).build, id);
});

test('the id is made from the page text: any change to Index.html is a new build, and the same text is the same build', () => {
  const app = makeApp({ as: TECH });
  const text = fs.readFileSync(path.join(APP_DIR, 'Index.html'), 'utf8');
  const withText = (t) => { app.ctx.HtmlService.createHtmlOutputFromFile = () => ({ getContent: () => t }); return app.ctx.Build.id(); };
  const same = withText(text), tiny = withText(text.replace('<body', '<body ')), end = withText(text + ' '), back = withText(text);
  assert.strictEqual(same, back);
  assert.notStrictEqual(tiny, same);
  assert.notStrictEqual(end, same);
  assert.notStrictEqual(tiny, end);
});

test('a page whose build is the server\'s is current; one from an older build is told it is not, with the new id', () => {
  const app = makeApp({ as: TECH });
  const id = boot(app).build;
  assert.deepStrictEqual(app.call('serverBuild', id).value, { build: id, current: true });
  assert.deepStrictEqual(app.call('serverBuild', 'an-older-build').value, { build: id, current: false });
});

test('a page that sent no build, or a server that cannot read its page, never calls a page old', () => {
  const app = makeApp({ as: TECH });
  assert.strictEqual(app.call('serverBuild').value.current, true);
  assert.strictEqual(app.call('serverBuild', '').value.current, true);
  app.ctx.HtmlService.createHtmlOutputFromFile = () => { throw new Error('no such file'); };
  assert.strictEqual(app.ctx.Build.id(), '');
  assert.deepStrictEqual(app.call('serverBuild', 'an-older-build').value, { build: '', current: true });
  assert.strictEqual(boot(app).build, '');
});

test('the build check answers only a technician, and counts for nothing against the hourly limit', () => {
  const app = makeApp({ as: 'nobody@nssk12.org' });
  assert.match(app.call('serverBuild', 'x').error, /Not signed in as a tech/);
  app.as(TECH);
  app.ctx.RateLimit.WRITES_PER_HOUR = 1;
  for (let i = 0; i < 5; i++) assert.ok(!app.call('serverBuild', 'x').error);
  assert.deepStrictEqual(Object.keys(app.gas.state.cache).filter((k) => /^rl:/.test(k)), []);
});
