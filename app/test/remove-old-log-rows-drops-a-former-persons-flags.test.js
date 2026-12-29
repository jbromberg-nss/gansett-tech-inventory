// Decision D4: a former person's flags (Person_Flags rows) go in the same Remove old Log rows run that drops their Former_People row,
// so a flag never names a person nothing else names. A person still named by something stays, with their flags.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

function idle(app, n) {
  const owners = new Set(app.rows('Devices').map((d) => d.person).concat(app.rows('Deleted_Devices').map((d) => d.person)));
  const text = JSON.stringify(app.rows('Log'));
  return app.rows('People').filter((p) => p.role === 'student' && !owners.has(p.email) && text.indexOf(p.email) < 0).slice(0, n);
}

test('Remove old Log rows drops the Person_Flags rows of a former person it forgets, and keeps those of one a Log row still names', () => {
  const app = makeApp({ as: ADMIN });
  app.ctx.now_ = () => new Date('2026-12-09T15:00:00.000Z');
  const [a, b] = idle(app, 2);
  const fp = (p) => ({ tab: 'Former_People', record: { email: p.email, firstName: p.firstName, lastName: p.lastName, role: p.role, school: p.school, grade: p.grade, removed: '2011-01-01' } });
  const flag = (p) => ({ tab: 'Person_Flags', record: { person: p.email, flag: 'Retained', note: 'held back', setBy: TECH, setAt: '2010-01-01T00:00:00.000Z' } });
  const logRow = (i, o) => ({ tab: 'Log', record: Object.assign({ txId: 'tx-' + i, when: '2010-01-01T00:00:00.000Z', tech: TECH, action: 'Assign', serial: 'S' + i, person: '', system: 'Record', field: 'room', old: '', 'new': '', result: 'done' }, o) });
  app.ctx.Store.commit({ appends: [
    fp(a), fp(b), flag(a), flag(b),
    logRow(1, { person: a.email, field: 'person', 'new': a.email }),
    logRow(2, { when: '2026-12-01T00:00:00.000Z', person: b.email, field: 'person', old: b.email }) // a recent row keeps b
  ] });
  const r = app.call('runLogTrim', 10).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(app.rows('Former_People').map((x) => x.email), [b.email]);
  assert.deepStrictEqual(app.rows('Person_Flags').map((x) => x.person), [b.email], 'a\'s flag went with a\'s name');
});
