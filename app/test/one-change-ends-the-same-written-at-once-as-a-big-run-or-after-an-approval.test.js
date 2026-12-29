// One change can reach Google Admin at once, as a big run (over "Big change from") or after an approval. The three must leave Google Admin the
// same, including once somebody has typed in Google Admin since the nightly copy (a note, an Asset ID).
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

const FIELDS = ['annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes', 'orgUnitPath', 'status'];
const TYPED = { note: { notes: 'Screen cracked, parent billed' }, assetId: { annotatedAssetId: 'TYPED-TODAY' } };
// An assigned device holds no room, so a room change is made to spares; every other change is made to assigned devices.
const SPARES = { 'a room change': true };
const CHANGES = {
  'a room change': (app, s) => app.call('runBulk', 'room', 'Room 9', s.join('\n')),
  'an unassign': (app, s) => app.call('runBulk', 'unassign', '', s.join('\n')),
  'a delete': (app, s) => app.call('runBulk', 'delete', 'e-waste', s.join('\n'), { warrantyOk: s }),
  'Write records to Google Admin': (app, s) => app.call('resyncDevices', s, {})
};

function outcome(way, name, change, typed) {
  const app = fresh({ needApproval: way === 'approval' ? 'yes' : 'no', bigRun: way === 'big run' ? '1' : '25' });
  const copy = Object.fromEntries(app.rows('GAdmin_Copy').map((c) => [c.serial, c]));
  const wantsSpare = !!SPARES[name];
  const serials = app.rows('Devices').filter((d) => d.school === 'NPS' && (wantsSpare ? d.role === 'spare' && !d.person : d.person) && !d.number && copy[d.serial] && copy[d.serial].status !== 'DEPROVISIONED' && !copy[d.serial].assetId)
    .slice(0, 2).map((d) => d.serial);
  if (typed) serials.forEach((s) => app.g().patchDevice(s, TYPED[typed])); // after the nightly copy
  const r = change(app, serials);
  assert.ok(r.value && r.value.ok, JSON.stringify(r).slice(0, 300));
  if (way === 'approval' && app.waiting().length) assert.ok(app.call('approveWaiting', app.waiting().map((w) => w.serial)).value.ok);
  app.drain();
  assert.strictEqual(app.waiting().length, 0, 'nothing waits any more');
  const g = app.ctx.Services.gadmin().getDevice(serials[0]);
  return FIELDS.map((f) => f + '=' + (g[f] || '')).join('; ').replace(/\n+/g, ' / ');
}

[['', 'nothing typed in Google Admin'], ['note', 'a note typed in Google Admin today'], ['assetId', 'an Asset ID typed in Google Admin today']].forEach(([typed, words]) => {
  Object.keys(CHANGES).forEach((name) => test(words + ': ' + name + ' ends the same written at once, as a big run and after an approval', () => {
    const direct = outcome('at once', name, CHANGES[name], typed);
    ['big run', 'approval'].forEach((way) => {
      const other = outcome(way, name, CHANGES[name], typed);
      assert.ok(other === direct, 'at once: ' + direct + '\n' + way + ': ' + other);
    });
  }));
});
