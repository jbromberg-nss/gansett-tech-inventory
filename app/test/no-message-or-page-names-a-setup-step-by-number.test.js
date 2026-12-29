// Review 4 (use), minors 4 and 15: Status told the owner to run installTriggers "(SETUP.md, step 10)", a step that does not exist: SETUP.md
// has steps 1 to 9 and a table of proofs, and a number goes stale the day a step is added. A message or page that points at SETUP.md names the
// step by its title, and the title must be one SETUP.md really has. Also: the role test's last line is words, and the owner is told nothing
// about a ticket number.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp } = require('../local/app');

const dir = path.join(__dirname, '../apps-script');
const sources = fs.readdirSync(dir).filter((f) => /\.(js|html)$/.test(f) && !/^Fake/.test(f)).map((f) => ({ f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));
const setup = fs.readFileSync(path.join(__dirname, '../SETUP.md'), 'utf8');
// The titles SETUP.md has: the bold words that open a numbered step, a proof's row, or a section.
const titles = new Set();
[...setup.matchAll(/^\d+\. \*\*([^*]+?)\.?\*\*/gm), ...setup.matchAll(/^\| \d+b? \| \*\*([^*]+?)\.?\*\*/gm), ...setup.matchAll(/^## (.+)$/gm)]
  .forEach((m) => titles.add(m[1].replace(/:$/, '').trim()));
const decoded = (t) => t.replace(/\\u([0-9a-f]{4})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)));

test('no source file or page names a SETUP step or proof by its number', () => {
  const bad = [];
  sources.forEach(({ f, text }) => decoded(text).split('\n').forEach((line, i) => {
    if (/SETUP(\.md)?[^.\n]{0,12}\b(step|proof|row)s? \d/i.test(line)) bad.push(f + ':' + (i + 1) + ' ' + line.trim().slice(0, 120));
  }));
  assert.deepStrictEqual(bad, []);
});

test('every SETUP.md title a message points at is a title SETUP.md has', () => {
  const asked = [];
  sources.forEach(({ f, text }) => [...decoded(text).matchAll(/SETUP\.md, \u201c([^\u201d]+)\u201d/g)].forEach((m) => asked.push([f, m[1]])));
  assert.ok(asked.length >= 3, 'the messages that point at SETUP.md are found: ' + asked.length);
  const missing = asked.filter(([, t]) => ![...titles].some((h) => h === t || h.startsWith(t)));
  assert.deepStrictEqual(missing, [], 'titles in SETUP.md: ' + [...titles].join(' | '));
});

test('the role test says in words that Runs as must name the tool account, and names no ticket', () => {
  const app = makeApp({ props: { SERVICES: 'fake' }, as: 'gti-tool@nssk12.org' });
  Object.assign(app.gas.state.props, { ROLE_TEST_SERIAL: app.rows('Devices').find((d) => d.role === 'spare').serial });
  const out = app.call('roleTest');
  assert.ok(out.value, JSON.stringify(out));
  const last = out.value.split('\n').filter((l) => /^NOTE Runs as/.test(l));
  assert.strictEqual(last.length, 1);
  assert.ok(!/<text|<empty>|chars:/.test(out.value), 'no line is a shape');
  assert.match(last[0], /must name the tool account/);
  assert.ok(!/T22/.test(out.value));
});
