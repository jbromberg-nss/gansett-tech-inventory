// The suite-wide check (app/test/run.js) fails when a debug line or an error message names a fixture person. A name typed in lower case, or
// in capitals (Actions.serial upper-cases what is typed), or only one part of it, is still the person (review 3, B1). F1 names only.
'use strict';

const assert = require('assert');
const { findIdentity } = require('../local/identity');

const hit = (line) => findIdentity([line]).length === 1;

test('a full name, a surname or a given name is found in any case, alone or in a sentence', () => {
  ['No device with serial ALBON.', 'asked for albon', 'Albon', 'Alexander Albon', 'ALEXANDER ALBON', 'alexander', 'ref abcdefgh: lent to Alberto',
    'user albon34', 'NPS7440-ASCARI', 'x aalbon34 y'].forEach((line) => assert.ok(hit(line), line));
});

test('a number, an email address and an ordinary word are judged as before', () => {
  assert.ok(hit('student 999850 not found'));
  assert.ok(hit('mail to somebody@example.org'));
  assert.ok(!hit('Something went wrong (ref abcdefgh).'));
  assert.ok(!hit('saving is paused in case something is stuck'), 'a surname that is also an ordinary word is looked for only with a first name');
  assert.ok(!hit('a text of 12 chars'));
});
