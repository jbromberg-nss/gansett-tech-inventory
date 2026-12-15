// Runs every app/test/*.test.js with plain node (no dependencies), then the
// suite-wide identity check: no debug log line or error message seen during
// the whole run may contain an email, a fixture name, a student number or a
// staff ID.
//
//   node app/test/run.js            all tests
//   node app/test/run.js gate       only files whose name contains "gate"
'use strict';

const fs = require('fs');
const path = require('path');
const { captured } = require('../local/gas-fakes');
const { findIdentity } = require('../local/identity');

const tests = [];
global.test = (name, fn) => tests.push({ name, fn, file: currentFile });
let currentFile = '';

const filter = process.argv[2] || '';
const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js') && f.includes(filter)).sort();
for (const f of files) { currentFile = f; require(path.join(__dirname, f)); }

(async () => {
  let pass = 0;
  const failures = [];
  for (const t of tests) {
    try {
      await t.fn();
      pass += 1;
    } catch (e) {
      failures.push(t);
      console.log('FAIL ' + t.file + ' > ' + t.name + '\n     ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n     '));
    }
  }

  // Suite-wide: identity in anything the code logged or threw.
  const hits = findIdentity(captured.lines.concat(captured.errors));
  const scanned = captured.lines.length + captured.errors.length;
  if (hits.length) {
    failures.push({ name: 'identity-free logs and errors' });
    console.log('FAIL identity-free logs and errors: ' + hits.length + ' line(s) name a person, e.g.');
    hits.slice(0, 5).forEach((h) => console.log('     [' + h.kind + ' ' + h.match.replace(/./g, (c, i) => (i ? '*' : c)) + '] ' + h.line.slice(0, 160)));
  } else if (!filter && scanned < 10) {
    failures.push({ name: 'identity-free logs and errors' });
    console.log('FAIL identity-free logs and errors: only ' + scanned + ' lines scanned; the suite should exercise logging');
  } else {
    pass += 1;
  }

  console.log((failures.length ? 'FAILED' : 'OK') + ': ' + pass + ' passed, ' + failures.length + ' failed' +
    ' (' + files.length + ' files; identity scan over ' + scanned + ' log lines and error messages)');
  process.exit(failures.length ? 1 : 0);
})();
