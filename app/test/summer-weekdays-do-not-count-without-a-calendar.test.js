// Decision D11: with no school calendar covering the dates, the weekday count behind "idle" and "unused" still skips the District's quiet
// window (20 June to 1 September by default): a device last used in June is not "58 weekdays" idle on 3 September.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

test('the plain weekday count leaves out the quiet window days; outside the window it still counts every weekday', () => {
  const app = makeApp({ as: 'astella@nssk12.org' });
  const A = app.ctx.Audit;
  // Monday 1 March to Friday 5 March 2027: five weekdays after Monday 1 March is 4, up to Friday.
  assert.strictEqual(A.weekdays('2027-03-01', '2027-03-05', 'NPS'), 4);
  // 18 June (Friday) to 3 September (Friday) 2027: after the 18th, the 21st to 1 September are in the window. Only 18 to 19 June and 1 to 3 September count.
  // Weekdays after 18 June up to 3 September that are outside 06-20 .. 08-31: none in June (19 and 20 are a weekend), Sept 1, 2, 3.
  assert.strictEqual(A.weekdays('2027-06-18', '2027-09-03', 'NPS'), 3);
  assert.strictEqual(A.dayWord('2027-06-18', '2027-09-03', 'NPS'), 'weekdays');
  // A window the District moved is the one that is skipped.
  app.as('sdomenicali@nssk12.org');
  assert.ok(app.call('saveDistrict', { quietFrom: '07-01', quietTo: '08-15' }).value);
  const expected = (() => {
    let n = 0;
    for (let t = Date.parse('2027-06-19T12:00:00Z'); t <= Date.parse('2027-09-03T12:00:00Z'); t += 86400000) {
      const day = new Date(t), md = day.toISOString().slice(5, 10);
      if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6 && !(md >= '07-01' && md < '08-15')) n++;
    }
    return n;
  })();
  assert.strictEqual(app.ctx.Audit.weekdays('2027-06-18', '2027-09-03', 'NPS'), expected);
});
