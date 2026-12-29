// Rule 76: a blank warranty end may be offered from a batch (the last three characters of the service tag and the same model);
// both devices must name a model, so a blank model never matches a batch.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

test('a device with no model is not offered a batch warranty date, and neither is a batch member with no model', () => {
  const app = makeApp({ as: 'sdomenicali@nssk12.org' });
  const csv = [
    'Serial,Model,School,Role,Warranty end',
    'AAA1TTT,Dell 3120,NPS,spare,2029-06-30',
    'BBB2TTT,,NPS,spare,',          // no model: not offered
    'CCC3TTT,Dell 3120,NPS,spare,', // same model: offered
    'DDD4UUU,,NPS,spare,2029-06-30',
    'EEE5UUU,Dell 3120,NPS,spare,' // the batch member has no model: not offered
  ].join('\n');
  const p = app.call('previewImport', csv).value;
  const by = (s) => p.rows.find((r) => r.serial === s);
  assert.strictEqual(by('BBB2TTT').warrantyEnd, '');
  assert.strictEqual(by('CCC3TTT').warrantyEnd, '2029-06-30');
  assert.strictEqual(by('EEE5UUU').warrantyEnd, '');
});
