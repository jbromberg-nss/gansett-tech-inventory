// Tests that are red on purpose, for a reason somebody else is fixing: run.js shows them as KNOWN and does not fail the run. A test listed here
// that passes fails the run ("take it off the list"), so whoever fixes the cause empties this list in the same merge. Match is by file and the
// exact test name.
'use strict';

// Each entry: { file: 'x.test.js', test: 'its exact name', reason: 'who is fixing what' }.
module.exports = [];
