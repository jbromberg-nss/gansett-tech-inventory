// Review round 3, year part m6. After "Devices of the leaving classes become spares" at a school with no Spare OU, the spares stay in the old
// class-year OU and the Audit listed "sits in <OU> in Google Admin" with no fix and no instruction. The finding names what clears it.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

test('a spare sitting in another school\'s OU, where its school has no spare OU, says to set that OU or move it', () => {
  const app = runCopies(makeApp({ as: 'sdomenicali@nssk12.org' }));
  const S = app.ctx.Store;
  const d = S.read('Devices').find((x) => x.role === 'spare' && x.school === 'NES' && S.read('GAdmin_Copy').some((c) => c.serial === x.serial));
  const c = S.read('GAdmin_Copy').find((x) => x.serial === d.serial);
  S.commit({ updates: [{ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, { orgUnit: '/NPS/Students/2035' }) }] });
  const f = app.call('auditList', '').value.findings.find((x) => x.check === 'school' && x.serial === d.serial);
  assert.ok(f, 'the school finding');
  assert.match(f.text, /sits in .*NPS\/Students\/2035.* in Google Admin\./);
  assert.match(f.text, /NES has no OU set for a spare, so the tool leaves it where it is: an admin sets that OU in Management \u2192 Schools, or the device is moved in Google Admin/);
});
