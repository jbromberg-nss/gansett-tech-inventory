// The suite-wide identity check itself (run.js applies it to everything the
// suite logged). These planted lines prove it would catch a leak; they are
// checked directly and never go into the captured log.
'use strict';

const assert = require('assert');
const { findIdentity } = require('../local/identity');

test('the identity scan catches emails, names, student numbers and staff IDs', () => {
  const planted = [
    'refused: mchilton33@nssk12.org',
    'moved device for Max Chilton',
    'student Verstappen has two devices',
    'id 999123 not found',
    'staff 9001 refused',
    'user twolff not found'
  ];
  assert.deepStrictEqual(findIdentity(planted).map((h) => h.kind), ['email', 'name', 'name', 'number', 'number', 'name']);
});

test('the identity scan lets identity-free lines through', () => {
  const clean = [
    'refused at the tech gate: S33-K7QF4',
    'live read failed for FXVM0SD: GAdmin 403 for [email], user [number]',
    'Busy: another change is being saved. Try again.',
    'ref 1a2b3c4d: Error: fake Sheets: injected failure'
  ];
  assert.deepStrictEqual(findIdentity(clean), []);
});
