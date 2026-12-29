// Review round 3, year part m2. "Skip this year" on a summer step is kept per school year, but a Hide of the same step's Audit finding was
// matched on its id alone (summer:<step>:<school>), and a hide with no number of days is for good, so a step hidden in 2027 stayed hidden
// in September 2028. The school year is in the id now (summer:<step>:<school>:<2027-28>).
'use strict';

const assert = require('assert');
const { world } = require('./year-world');

test('a summer step hidden in 2027 shows again in 2028', () => {
  const app = world({ start: '2027-08-30T15:00:00Z' });
  app.iiqRollover(); // IIQ moves everyone up; the class of 2031 moves from NPS to NHS (a whole class leaves a school)
  app.moveOu('/NPS/Students/2031', '/NHS/Students/2031');
  app.nightly('2027-09-01'); app.at('2027-09-01', 10);
  const find = () => app.audit().findings.filter((f) => f.check === 'summer');
  const y1 = find();
  assert.ok(y1.length > 0, 'a summer finding exists in 2027');
  assert.ok(y1.every((f) => /:2027-28$/.test(f.id)), 'the id carries the school year: ' + y1.map((f) => f.id));
  const target = y1[0].id;
  assert.ok(app.fresh('hideFinding', target, 'we do this by hand', 0).value.ok);
  assert.ok(find().some((f) => f.id === target && f.hidden), 'hidden in 2027');
  app.iiqRollover();
  app.moveOu('/NPS/Students/2032', '/NHS/Students/2032');
  app.nightly('2028-09-01'); app.at('2028-09-01', 10);
  const again = find().filter((f) => f.id === target.replace('2027-28', '2028-29'));
  assert.ok(again.length > 0, 'the same step is open again in 2028: ' + find().map((f) => f.id));
  assert.strictEqual(again[0].hidden, null, 'and last year’s hide does not hide it');
});
