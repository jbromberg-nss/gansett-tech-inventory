// The real copy is pushed without the Fake*.js files (the test copy's fake outside systems; .claspignore, review 2 architecture minor 5):
// with SERVICES set to real, every file the real copy holds loads and the real services are made without them, and a copy that
// forgot SERVICES says so plainly instead of throwing a ReferenceError.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeGas, APP_DIR } = require('../local/gas-fakes');

function load(props) {
  const gas = makeGas({ active: 'sdomenicali@nssk12.org', props });
  const ctx = vm.createContext(Object.assign({}, gas.globals));
  gas.setContext(ctx);
  fs.readdirSync(APP_DIR).filter((f) => f.endsWith('.js') && !/^Fake/.test(f)).sort()
    .forEach((f) => vm.runInContext(fs.readFileSync(path.join(APP_DIR, f), 'utf8'), ctx, { filename: f }));
  return ctx;
}

test('.claspignore keeps the Fake*.js files out of a push and nothing else the app needs', () => {
  const lines = fs.readFileSync(path.join(APP_DIR, '.claspignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  assert.deepStrictEqual(lines, ['**/**', '!appsscript.json', '!*.js', '!*.html', 'Fake*.js']);
});

test('with SERVICES real, the files without the Fake files load and make every real service', () => {
  const ctx = load({ SERVICES: 'real' });
  assert.strictEqual(typeof ctx.FakeStore, 'undefined');
  ['gadmin', 'pdq', 'meraki', 'iiqUsers', 'dell', 'drive', 'mail'].forEach((s) => assert.ok(ctx.Services[s](), s));
});

test('without the Fake files and without SERVICES real, the fake services stop with a plain message', () => {
  const ctx = load({});
  assert.throws(() => ctx.Services.gadmin(), (e) => e.name === 'UserError' && /no fake data, so its SERVICES setting must be "real"/.test(e.message));
});

test('no file of the real copy names a Fake module outside Services.js', () => {
  fs.readdirSync(APP_DIR).filter((f) => /\.(js|html)$/.test(f) && !/^Fake/.test(f) && f !== 'Services.js').forEach((f) => {
    const code = fs.readFileSync(path.join(APP_DIR, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    assert.ok(!/\bFake[A-Z]\w*|\bmakeFake\w*/.test(code), f + ' uses a Fake module');
  });
});
