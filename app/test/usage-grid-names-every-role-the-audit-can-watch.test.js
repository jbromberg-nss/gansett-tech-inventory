// Management → Schools lists a row for every role the Audit's usage checks can watch, each in words a technician uses (never the role's
// key). "windows desktop" (assigned Windows desktops, off to begin with, rule 42) was a key the page had no words for.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeApp } = require('../local/app');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
function slice(from, to) {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a > 0 && b > a, 'Index.html no longer has ' + from.trim());
  return html.slice(a, b);
}

test('every role a usage check can watch has words on the page: assigned Windows desktops are named like the laptops, and the help says they start off', () => {
  const app = makeApp({ as: 'sdomenicali@nssk12.org' });
  const roles = [...new Set(app.ctx.Audit.usageChecks().flatMap((c) => c.roles))];
  assert.ok(roles.includes('windows desktop') && roles.includes('windows laptop'));
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(slice('  var ROLE_WORDS = ', '  var NUMBERED = ') + slice('      var roleWord = ', "      html += '<h4 style=\"margin:14px 0 4px\">Usage checks at") + '; this.roleWord = roleWord;', ctx);
  for (const r of roles) {
    const word = ctx.roleWord(r);
    assert.match(word, /^[A-Z]/, r + ' shows as "' + word + '"');
    assert.notStrictEqual(word, r, r + ' is shown by its key');
  }
  assert.strictEqual(ctx.roleWord('windows desktop'), 'Assigned Windows desktops');
  assert.strictEqual(ctx.roleWord('windows laptop'), 'Assigned Windows laptops');
  assert.match(html, /For Unused, everything else \(assigned Windows desktops, kiosks, equipment, loaners\) starts off until an admin switches it on/);
});

test('the server starts desktops off for Unused and lists them in the grid it sends the page', () => {
  const app = makeApp({ as: 'sdomenicali@nssk12.org' });
  const unused = app.ctx.Audit.usageChecks().find((c) => c.id === 'unused');
  assert.ok(unused.roles.includes('windows desktop'));
  assert.ok(!unused.start.includes('windows desktop'), 'desktops start off');
  assert.strictEqual(app.ctx.Audit.usageGrid('NPS', {})['unused:windows desktop'], false);
});
