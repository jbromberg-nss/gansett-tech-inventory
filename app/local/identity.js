// Finds person identity in text: any email, any fixture name, student number
// or staff ID. Used by the suite-wide check in app/test/run.js.
'use strict';

const { load } = require('./fixtures');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let patterns = null;
function build() {
  const { students, staff, users } = load().identity;
  const names = new Set();
  const numbers = new Set();
  students.forEach((s) => { names.add(s.First_Name + ' ' + s.Last_Name); names.add(s.Last_Name); numbers.add(s.Student_Number); });
  staff.forEach((s) => { names.add(s.First_Name + ' ' + s.Last_Name); names.add(s.Last_Name); numbers.add(s.Staff_ID); names.add(s.Username); });
  users.forEach((u) => { names.add(u.name.fullName); names.add(u.primaryEmail.split('@')[0]); });
  const list = [...names].filter((n) => n.length >= 3);
  return [
    { kind: 'email', re: EMAIL },
    // Case-sensitive whole words: "Hill" is a surname, "hill" in a sentence is not.
    { kind: 'name', re: new RegExp('(?<![A-Za-z])(' + list.map(reEscape).join('|') + ')(?![A-Za-z])') },
    { kind: 'number', re: new RegExp('(?<!\\d)(' + [...numbers].map(reEscape).join('|') + ')(?!\\d)') }
  ];
}

// Returns [{ kind, match, line }] for every line that names a person.
function findIdentity(lines) {
  patterns = patterns || build();
  const hits = [];
  lines.forEach((line) => {
    for (const p of patterns) {
      const m = p.re.exec(line);
      if (m) { hits.push({ kind: p.kind, match: m[0], line }); break; }
    }
  });
  return hits;
}

module.exports = { findIdentity };
