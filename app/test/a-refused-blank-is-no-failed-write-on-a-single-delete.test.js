// ADR-0005 rule 83: a refused blank does not stop a delete and "is not counted as a failed write", whichever way the delete was sent.
// Five single deletes whose blanks Google Admin refused, and whose deprovisions all took, leave writes on and the answer free of a refusal.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

test('five deletes that deprovisioned every device do not switch writes off because the blanks were refused', () => {
  const app = fresh({ alertEmails: 'alerts1@nssk12.org' });
  const list = assigned(app, 5);
  app.fail('patchDevice', 400, 5);
  list.forEach((d) => { const r = app.ok('deleteDevice', d.serial, 'e-waste', { warrantyOk: true }); assert.doesNotMatch(r.message, /refused/); app.tick(); });
  list.forEach((d) => assert.strictEqual(app.google(d.serial).status, 'DEPROVISIONED'));
  assert.ok(app.ctx.Actions.writes().on, 'writes stay on');
  assert.strictEqual(app.ctx.FakeControl.mail().length, 0);
  assert.strictEqual(app.rows('Log').filter((l) => l.system === 'Note').length, 5, 'what the blank left on each device is saved as a Log note');
});
