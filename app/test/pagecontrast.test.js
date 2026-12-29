// The chosen button of a Management card (the Bulk selection buttons, a Rollover step's Done / by hand / Skip, the Calendar's shown year)
// is readable: text against background at least 4.5:1 (WCAG AA). The page's own CSS is read from Index.html and the colours worked out
// the way a browser would for these rules, so a later rule cannot quietly put dark text on a dark button again.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

const vars = {};
for (const m of /--([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,6})/g[Symbol.matchAll](css)) vars[m[1]] = m[2];
const color = (v) => { const m = /var\(--([a-z0-9-]+)\)/.exec(v); const hex = m ? vars[m[1]] : v; assert.ok(/^#[0-9a-f]{6}$/i.test(hex), 'not a colour: ' + v); return hex; };
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const x = lum(color(a)), y = lum(color(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// The declarations of one selector's rule (the last rule with exactly that selector wins).
function rule(selector) {
  const all = [...css.matchAll(/(^|\n)\s*([^{}\n]+?)\s*\{([^}]*)\}/g)].filter((m) => m[2].split(',').map((s) => s.trim()).includes(selector));
  assert.ok(all.length, 'no rule for ' + selector);
  const d = {};
  all.forEach((m) => m[3].split(';').forEach((p) => { const [k, ...v] = p.split(':'); if (k && v.length) d[k.trim()] = v.join(':').trim(); }));
  return d;
}

test('the chosen button in a Management card is light on dark with a contrast above 4.5:1, not dark on dark', () => {
  const on = rule('.mg .btn.on');
  assert.ok(on.background && on.color, 'the rule sets both its background and its text colour, so no other rule decides one of them');
  const r = ratio(on.color, on.background);
  assert.ok(r >= 4.5, 'contrast ' + r.toFixed(2) + ':1');
  // the rule that sets the ordinary Management button background has the lower specificity, so it cannot win over the chosen one
  assert.ok(rule('.mg .btn').background, 'the ordinary Management button');
  assert.ok('.mg .btn.on'.split('.').length > '.mg .btn'.split('.').length);
});

test('the ordinary chosen button (outside Management) is readable too', () => {
  const on = rule('.btn.on');
  assert.ok(ratio(on.color, on.background) >= 4.5);
});
