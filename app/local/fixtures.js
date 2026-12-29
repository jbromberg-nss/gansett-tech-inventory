// Loads the F1 fixtures (../../fixtures) for the fakes, and builds the master
// record's starting rows (Techs, People, Devices) for tests and the preview.
// Synthetic data only: no real person ever appears here (fixtures/README.md).
'use strict';

const fs = require('fs');
const path = require('path');

// fixtures/ holds the sample set (committed). real-data/fixtures holds the
// same people built with the district's own values (hostnames, OU names), made
// by: node fixtures/generate.js --district real-data/district.json --out real-data/fixtures
// It is gitignored. Tests always use the sample; the preview and the test copy
// use the real-flavoured set when it exists.
const DIR = path.join(__dirname, '..', '..', 'fixtures');
const REAL_DIR = path.join(__dirname, '..', '..', 'real-data', 'fixtures');
const REAL_DISTRICT = path.join(__dirname, '..', '..', 'real-data', 'district.json');
const TODAY = '2026-12-09T12:00:00.000Z'; // the fixtures' "today"

// { dir, district, real }: the real-flavoured set if there is one, else the sample.
function pick() {
  const real = fs.existsSync(path.join(REAL_DIR, 'gadmin-users.json')) && fs.existsSync(REAL_DISTRICT);
  return { dir: real ? REAL_DIR : DIR, real, district: JSON.parse(fs.readFileSync(real ? REAL_DISTRICT : path.join(DIR, 'district.sample.json'), 'utf8')) };
}

let dir = DIR;
function csv(name) {
  const from = /^f1-/.test(name) ? DIR : dir; // the hand-kept lists are the same for both sets
  const [head, ...lines] = fs.readFileSync(path.join(from, name), 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((l) => { const v = l.split(','); const o = {}; cols.forEach((c, i) => { o[c] = v[i] || ''; }); return o; });
}
const json = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

const caches = {};
function load(from) {
  dir = from || DIR;
  if (caches[dir]) return caches[dir];
  let cache;
  const students = csv('f1-students.csv');
  const staff = csv('f1-staff.csv');
  const users = json('gadmin-users.json');
  const bySecondId = {};
  users.forEach((u) => { (u.externalIds || []).forEach((x) => { bySecondId[x.value] = u; }); });

  // People as the nightly copy would hold them (GAdmin users + IIQ user records).
  const people = [];
  students.forEach((s) => {
    const u = bySecondId[s.Student_Number];
    if (!u) return;
    const g = Number(s.Grade_Level);
    const transition = /\/Transition$/.test(u.orgUnitPath);
    people.push({
      email: u.primaryEmail, firstName: u.name.givenName, lastName: u.name.familyName, role: 'student',
      secondId: s.Student_Number, grade: g === 0 ? 'K' : String(g), gradeSource: 'IIQ',
      school: transition ? 'NPS' : g <= 4 ? 'NES' : g <= 8 ? 'NPS' : 'NHS', schoolSource: 'IIQ',
      transition: transition ? 'yes' : '', suspended: u.suspended ? 'yes' : '', refreshed: TODAY
    });
  });
  staff.forEach((s) => {
    const u = bySecondId[s.Staff_ID];
    if (!u) return;
    people.push({
      email: u.primaryEmail, firstName: u.name.givenName, lastName: u.name.familyName, role: 'staff',
      secondId: s.Staff_ID, grade: '', gradeSource: '', school: s.Home_School, schoolSource: 'IIQ',
      transition: '', suspended: u.suspended ? 'yes' : '', refreshed: TODAY
    });
  });

  const techs = staff.filter((s) => s.Tech_Role).map((s) => ({
    email: bySecondId[s.Staff_ID] ? bySecondId[s.Staff_ID].primaryEmail : s.Username + '@nssk12.org', role: s.Tech_Role, homeSchools: s.Home_School
  }));

  const gadminDevices = json('gadmin-chromeos-devices.json');
  const pdqDevices = json('pdq-devices.json');
  // A device's school is a column of assignments.csv, written by the generator, which knows it (rule 6: every device has one). It is not worked
  // out here from the OU or the hostname: that left the out-of-district Chromebooks and two devices no other system lists with none.
  const devices = csv('assignments.csv').map((a) => {
    if (a.School === undefined) throw new Error('fixtures: assignments.csv has no School column. Make the set again with node fixtures/generate.js (see fixtures/README.md).');
    if (!a.School) throw new Error('fixtures: ' + a.Serial + ' has no school in assignments.csv.');
    return {
      serial: a.Serial, school: a.School, role: a.Device_Role, number: a.Loaner_Station_Number,
      person: a.Assigned_Email, room: '', model: '', notes: '', warrantyEnd: '', updated: ''
    };
  });

  // What the fakes serve (FakeStore collections), one fixture file each.
  cache = {
    fakes: {
      gadminDevices, gadminUsers: users, gadminOrgUnits: json('gadmin-orgunits.json'), usageTruth: json('usage-truth.json'),
      pdqDevices, merakiClients: json('meraki-clients.json'), iiqUsers: json('iiq-users.json'),
      // The cell grids of the Sheet and Excel files the stand-in Drive reads (T80): hand-kept, so the same for every set.
      driveTables: JSON.parse(fs.readFileSync(path.join(DIR, 'drive-tables.json'), 'utf8'))
    },
    rows: { techs, people, devices },
    identity: { students, staff, users }
  };
  return (caches[dir] = cache);
}

module.exports = { load, pick, TODAY };
