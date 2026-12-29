// Review round 3, year part m5. Right after IIQ's own rollover (2 July) every student device is "behind" (grade only), and the one-finding-per-step
// form waited for the quiet window to end, so for two months the real findings sat among hundreds of identical lines that nobody could act on
// (the write steps cannot run before the window ends). The two write steps are listed from the day the summer opens, as one finding each saying
// when it can run; the date gate on the writes stays.
'use strict';

const assert = require('assert');
const { world } = require('./year-world');

test('in July the grade-only "behind" findings are one step finding that says when it clears, and the write is still refused until the window ends', () => {
  const app = world({ start: '2027-06-30T15:00:00Z' });
  app.nightly('2027-06-29');
  // The tool has written its annotated text on the assigned student devices of NPS (as the first live writes do)
  const people = {};
  app.rows('People').forEach((p) => { people[p.email] = p; });
  app.at('2027-06-29', 12);
  const serials = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && people[d.person] && people[d.person].role === 'student' && app.gdev(d.serial)).map((d) => d.serial);
  assert.ok(serials.length > 60, 'NPS students hold devices: ' + serials.length);
  for (let i = 0; i < serials.length; i += 100) app.fresh('resyncDevices', serials.slice(i, i + 100), { fields: ['annotatedUser', 'annotatedLocation'] });
  app.ticks();
  app.nightly('2027-06-30');
  assert.strictEqual(app.iiqRollover() > 100, true, 'IIQ moves everyone up a grade');
  app.nightly('2027-07-15'); app.at('2027-07-15', 10);
  const a = app.audit();
  const behind = a.findings.filter((f) => f.check === 'behind' && !f.hidden);
  assert.ok(behind.length < 20, behind.length + ' single "behind" findings in July');
  const step = a.findings.filter((f) => f.check === 'summer' && /step 3 of 6/.test(f.text));
  assert.ok(step.length >= 1, 'the Advance grades step is one finding per school: ' + a.findings.filter((f) => f.check === 'summer').map((f) => f.id));
  assert.ok(step.every((f) => /Nothing to do before 2027-09-01/.test(f.text) && /:2027-28$/.test(f.id)), step[0].text);
  assert.ok(!a.findings.some((f) => f.check === 'summer' && /step [124] of 6/.test(f.text)), 'the Google Admin steps wait for the window to end');
  const r = app.fresh('runSummerWrite', 'advanceGrades', { school: 'NPS' });
  assert.match(String(r.error || (r.value && r.value.message)), /quiet window ends on 2027-09-01/, 'the date gate on the writes stays');
});
