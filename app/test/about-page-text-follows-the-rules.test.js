// What the About page and the roster compare say about the user list and IIQ must agree with CONTEXT.md and ADR-0005: IIQ's owner field is
// left alone from go-live (rule 70), and a technician may add a manual user (rule 96), so nothing on the page may say nobody types people in.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');

test('the About page says IIQ\u2019s owner field goes stale from go-live and the tool leaves it alone, once', () => {
  const found = html.match(/IIQ[\u2019']s owner field goes stale from go-live; the tool leaves it alone\./g) || [];
  assert.strictEqual(found.length, 1);
  assert.match(html, /\['Incident IQ', 'Reads each user\u2019s student or staff number, grade and school every night\. IIQ\u2019s owner field goes stale/, 'it sits in the Incident IQ row of the systems table');
});

test('no text on the page says that nobody types people in or that the user list comes only from the nightly copies (rule 96)', () => {
  assert.doesNotMatch(html, /[Nn]obody types people|[Nn]o one types people|comes only from the nightly cop/);
  assert.match(html, /comes from the nightly copies of Google Admin and IIQ, plus the manual users added by hand/, 'the roster compare says who else is in the user list');
});
