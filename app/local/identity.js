// Finds person identity in text: any email, any fixture name, student number
// or staff ID. Used by the suite-wide check in app/test/run.js.
'use strict';

const { load } = require('./fixtures');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A fixture's given name or surname that is also an ordinary word the tool's own sentences use ("stuck", in "something is stuck"). The
// scan does not look for these on their own; a full name, a username and an email address that holds one are still found. Every other
// name part is looked for alone, in any case. Add a word here only after reading the lines it matched.
const ORDINARY = new Set(['stuck']);

let patterns = null;
function build() {
  const { students, staff, users } = load().identity;
  const full = new Set(), single = new Set(), numbers = new Set();
  const part = (n) => { n = String(n || '').trim(); if (n.length >= 3 && !ORDINARY.has(n.toLowerCase())) single.add(n); };
  students.concat(staff).forEach((s) => {
    full.add(s.First_Name + ' ' + s.Last_Name); part(s.First_Name); part(s.Last_Name);
    numbers.add(s.Student_Number || s.Staff_ID);
    if (s.Username) full.add(s.Username);
  });
  users.forEach((u) => { full.add(u.name.fullName); full.add(u.primaryEmail.split('@')[0]); part(u.name.givenName); part(u.name.familyName); });
  const list = [...full, ...single].filter((n) => n && n.length >= 3);
  return [
    { kind: 'email', re: EMAIL },
    // Whole words, in any case: a name typed as "chilton" or "CHILTON" (Actions.serial upper-cases what is typed) is still the name,
    // and so is one part of it, the first name or the surname on its own.
    { kind: 'name', re: new RegExp('(?<![A-Za-z])(' + list.map(reEscape).join('|') + ')(?![A-Za-z])', 'i') },
    { kind: 'number', re: new RegExp('(?<!\\d)(' + [...numbers].filter(Boolean).map(reEscape).join('|') + ')(?!\\d)') }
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
