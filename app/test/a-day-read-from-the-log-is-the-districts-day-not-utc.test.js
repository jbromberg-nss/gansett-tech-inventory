// Review round 3, year part m9. A day cut from an ISO time with slice(0, 10) is the UTC day, which is already tomorrow after 7 pm
// (8 pm in summer) in New York. A leaver's "removed" date, a device's "added on" day and the days the person and device pages show all
// came from the Log or a copy's time that way, so an evening action carried the next day's date. They go through localDay_ now.
'use strict';

const assert = require('assert');
const { world } = require('./year-world');

test('localDay_ is the New York day of an ISO time, and leaves a plain day alone', () => {
  const app = world();
  const f = app.ctx.localDay_;
  assert.strictEqual(f('2027-01-16T01:30:00.000Z'), '2027-01-15', '8:30 pm in winter');
  assert.strictEqual(f('2027-07-16T00:30:00.000Z'), '2027-07-15', '8:30 pm in summer');
  assert.strictEqual(f('2027-07-15T12:00:00Z'), '2027-07-15');
  assert.strictEqual(f('2027-07-15'), '2027-07-15');
  assert.strictEqual(f(''), '');
  assert.strictEqual(f(undefined), '');
});

test('a person who leaves the user list in an evening copy is removed on that day, not the next', () => {
  const app = world({ start: '2027-01-15T15:00:00Z' });
  app.nightly('2027-01-14');
  const gone = app.rows('People').find((p) => /33@/.test(p.email) && !p.email.startsWith('manual-')).email;
  app.coll('gadminUsers').del(gone);
  app.at('2027-01-15', 20.5); // 8:30 pm New York = 01:30 UTC on the 16th
  app.coll('control').put('today', '2027-01-15');
  app.copy(['people']);
  const row = app.rows('Former_People').find((r) => r.email === gone);
  assert.ok(row, 'the person was marked former');
  assert.strictEqual(row.removed, '2027-01-15');
});
