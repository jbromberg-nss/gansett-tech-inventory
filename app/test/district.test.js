// District settings (2026-12-15): the values that differ from one district to
// the next live in the master record's District tab (no second file); with no
// rows there the sample values are used.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

const plain = (x) => JSON.parse(JSON.stringify(x));
const clearCache = (app) => Object.keys(app.gas.state.cache).forEach((k) => { delete app.gas.state.cache[k]; });
const values = (st) => Object.fromEntries(st.fields.map((f) => [f.key, f.value]));

test('an empty District tab: the sample values, said plainly on Status and Management → District', () => {
  const app = makeApp({ as: ADMIN });
  const st = app.call('districtState').value;
  assert.strictEqual(st.source, 'sample');
  assert.deepStrictEqual(values(st), { emailDomain: 'nssk12.org', studentDigits: '6', staffDigits: '4', staffOuWords: 'Faculty, Staff, Admin', spareText: 'Spare from Class of <class year>', quietFrom: '06-20', quietTo: '09-01', exportsFolder: '', aiExportsFolder: '', exportViewers: '', bigRun: '25', failStop: '5', needApproval: 'no', liveFrom: '', alertEmails: '', flags: 'OOD' });
  assert.ok(st.fields.every((f) => f.value === f.sample && f.meaning));
  assert.deepStrictEqual(plain(app.call('status').value.district), { source: 'sample', problems: [], tab: 'District' });
  assert.match(app.as(TECH).call('districtState').error, /admin/i);
  assert.match(app.as(TECH).call('saveDistrict', { studentDigits: '7' }).error, /admin/i);
});

test('saving fills the master record\'s District tab; one Log entry; nonsense and a lock-out are refused whole', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  [[{ studentDigits: '0' }, /number of digits from 1 to 20/], [{ studentDigits: '21' }, /1 to 20/], [{ staffDigits: 'four' }, /Staff ID digits/],
    [{ studentDigits: '7-6' }, /range such as 6-7/], [{ emailDomain: 'not a domain' }, /domain such as example\.org/],
    [{ emailDomain: 'other.org' }, /Your own address is not at other\.org/]].forEach(([c, re]) => {
    assert.match(app.call('previewDistrict', c).error, re, JSON.stringify(c));
    assert.match(app.call('saveDistrict', c).error, re);
  });
  assert.strictEqual(app.book.tab('District').length, 1, 'only the header: nothing written');

  const p = app.call('previewDistrict', { studentDigits: '7', staffDigits: '4' }).value;
  assert.strictEqual(p.creates, true);
  assert.deepStrictEqual(plain(p.changes), [{ key: 'studentDigits', label: 'Student number digits', old: '6', 'new': '7' }]);
  assert.ok(p.before.student.total > 300 && p.before.student.wrong === 0, 'the F1 numbers are 6 digits');
  assert.strictEqual(p.after.student.wrong, p.after.student.total);
  assert.ok(p.before.staff.total > 10 && p.before.staff.wrong === 0, 'staff IDs are 4 digits');
  assert.strictEqual(app.book.tab('District').length, 1, 'a preview writes nothing');

  const st = app.call('saveDistrict', { studentDigits: '6-7' }).value;
  assert.strictEqual(st.source, 'tab');
  assert.strictEqual(values(st).studentDigits, '6-7');
  assert.ok(!Object.values(app.gas.state.drive.files).some((f) => /district/i.test(f.name)), 'no second file in Drive');
  assert.deepStrictEqual(app.book.tab('District').map((r) => r.slice(0, 2)), [
    ['Setting', 'Value'], ['Email domain', 'nssk12.org'], ['Student number digits', '6-7'], ['Staff ID digits', '4'], ['Staff OU names', 'Faculty, Staff, Admin'], ['Spare annotated user', 'Spare from Class of <class year>'], ['Quiet window starts', '06-20'], ['Quiet window ends', '09-01'], ['Exports folder', ''], ['AI-safe exports folder', ''], ['Who may open named exports', ''], ['Big change from (devices)', '25'], ['Failed writes before Google Admin writes switch off', '5'], ['Google Admin writes need approval', 'no'], ['First live run of Google Admin writes', ''], ['Alert email addresses', ''], ['Student flags', 'OOD']]);
  const log = app.rows('Log').filter((r) => r.action === 'District settings');
  assert.deepStrictEqual(log.map((r) => r['new']), ['Filled in the District tab of the master record', 'Student number digits: 6-7']);
  assert.strictEqual(new Set(log.map((r) => r.txId)).size, 1, 'one transaction');
  assert.strictEqual(app.call('status').value.district.source, 'tab');
  // Saving the same again writes nothing.
  app.call('saveDistrict', { studentDigits: '6-7' });
  assert.strictEqual(app.rows('Log').filter((r) => r.action === 'District settings').length, 2);
});

test('Audit goes by the digits: wrong-length IIQ numbers are listed, and a PDQ user name counts as a student only at that length', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const S = app.ctx.Store;
  const student = S.read('People').find((p) => p.role === 'student' && p.secondId && p.school === 'NPS');
  const pdqRow = S.read('PDQ_Copy').find((r) => r.serial === 'FXSK2LU');
  S.commit({ updates: [{ tab: 'PDQ_Copy', row: pdqRow._row, record: Object.assign({}, pdqRow, { lastUser: String(student.secondId), localUser: '' }) }] });
  let a = app.call('auditList', '').value;
  assert.ok(a.findings.some((f) => f.id === 'pdqStudent:FXSK2LU'), 'a 6-digit user name is a student');
  assert.ok(!a.findings.some((f) => f.check === 'iiqMissing' && /-digit/.test(f.facts || '')), 'no wrong lengths yet');

  app.call('saveDistrict', { studentDigits: '7' });
  a = app.call('auditList', '').value;
  assert.ok(!a.findings.some((f) => f.id === 'pdqStudent:FXSK2LU'), 'at 7 digits it is not');
  const nps = a.findings.find((f) => f.id === 'iiqMissing:NPS');
  assert.match(nps.text, /has an ID of the wrong length, for \d+ people at NPS/);
  assert.match(nps.facts, /6-digit number, not 7/);
});

test('the tab edited by hand: seen once the cache lapses; a nonsense value falls back to the sample and says so', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveDistrict', { staffDigits: '4-5' });
  const rows = { find: (f) => app.book.tab('District').find(f) }; // the fake swaps its row arrays on every write
  rows.find((r) => r[0] === 'Staff ID digits')[1] = '5';
  assert.strictEqual(values(app.call('districtState').value).staffDigits, '4-5', 'cached for 10 minutes');
  clearCache(app);
  assert.strictEqual(values(app.call('districtState').value).staffDigits, '5');
  rows.find((r) => r[0] === 'Staff ID digits')[1] = 'lots';
  clearCache(app);
  const st = app.call('districtState').value;
  assert.strictEqual(values(st).staffDigits, '4');
  assert.match(st.problems.join(' '), /Staff ID digits is a number of digits.*the sample value is used/);
  assert.match(app.call('status').value.district.problems.join(' '), /Staff ID digits/);
});

test('a new district at another domain: with an empty tab, FIRST_ADMIN\'s domain is the email domain', () => {
  const app = makeApp({ seed: false, as: 'boss@other-district.org', props: { FIRST_ADMIN: 'boss@other-district.org' } });
  app.as(app.gas.state.owner);
  app.ctx.setupSheet();
  app.as('boss@other-district.org');
  const st = app.call('districtState').value;
  assert.strictEqual(st.source, 'sample');
  assert.strictEqual(values(st).emailDomain, 'other-district.org');
  assert.strictEqual(st.fields[0].sample, 'other-district.org');
  assert.ok(app.call('status').value, 'the first admin gets in');
});

test('the email domain comes from the tab: sign-in follows it', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveDistrict', {});
  const rows = { find: (f) => app.book.tab('District').find(f) }; // the fake swaps its row arrays on every write
  rows.find((r) => r[0] === 'Email domain')[1] = 'other.org';
  clearCache(app);
  assert.match(app.call('status').error, /Not signed in as a tech/, 'nssk12.org addresses no longer count');
  rows.find((r) => r[0] === 'Email domain')[1] = 'nssk12.org';
  clearCache(app);
  assert.ok(app.call('status').value);
});

test('the fixture generator takes its district values from a file: domains, AD path, Wi-Fi names, renamed OUs', () => {
  const os = require('os');
  const path = require('path');
  const fs = require('fs');
  const { execFileSync } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gti-district-'));
  const sample = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'fixtures', 'district.sample.json'), 'utf8'));
  fs.writeFileSync(path.join(tmp, 'd.json'), JSON.stringify(Object.assign({}, sample, {
    hostDomain: 'corp.example', adBase: 'OU=Example Schools,DC=corp,DC=example', adNetbios: 'CORP', ssidStaff: 'Ex-Staff', ssidStudent: 'Ex-Kids',
    ouRename: { 'NPS/Students/Spares': 'NPS/Students/Spare Shelf', 'NPS/Students/Desktops': 'NPS/Students/Towers' }, extraOUs: ['Extra Room']
  })));
  try {
    execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'fixtures', 'generate.js'), '--district', path.join(tmp, 'd.json'), '--out', path.join(tmp, 'out')]);
    const lines = (f) => fs.readFileSync(path.join(tmp, 'out', f), 'utf8').trim().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l.replace(/,$/, '')));
    const ous = lines('gadmin-orgunits.json').map((o) => o.orgUnitPath);
    ['/NPS/Students/Spare Shelf', '/NPS/Students/Towers', '/NPS/Students/Towers/Library', '/Extra Room'].forEach((p) => assert.ok(ous.includes(p), p));
    assert.ok(!ous.includes('/NPS/Students/Spares'));
    const towersLib = lines('gadmin-orgunits.json').find((o) => o.orgUnitPath === '/NPS/Students/Towers/Library');
    assert.strictEqual(towersLib.parentOrgUnitPath, '/NPS/Students/Towers');
    assert.ok(lines('gadmin-chromeos-devices.json').some((d) => d.orgUnitPath === '/NPS/Students/Spare Shelf'));
    const pdq = lines('pdq-devices.json');
    assert.ok(pdq.every((d) => d.hostname.endsWith('.corp.example')));
    assert.ok(pdq.filter((d) => /^CORP\\/.test(d.lastUser)).length > 80, 'domain users');
    assert.ok(!pdq.some((d) => /DISTRICT\\/.test(d.lastUser)), 'no sample domain left; local accounts keep the device name');
    assert.match(pdq[0].activeDirectory[0].distinguishedName, /,OU=Example Schools,DC=corp,DC=example$/);
    const ssids = new Set(Object.values(JSON.parse(fs.readFileSync(path.join(tmp, 'out', 'meraki-clients.json'), 'utf8'))).flatMap((c) => c.records.map((r) => r.ssid)).filter(Boolean));
    assert.deepStrictEqual([...ssids].sort(), ['Ex-Kids', 'Ex-Staff']);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// The guard Jake asked for in place of a clean-up script: when this computer has real-data/ (gitignored), nothing git would publish may
// hold a value from it: district values that differ from the sample, real OU names, or a pattern in real-data/never-public.txt.
// real-data/ is looked for in $GTI_REAL_DATA, this checkout and the main checkout (a worktree has none of its own), so an agent's
// worktree is checked too. Where none is found the guard cannot check anything: it says so, and FAILS when GTI_REQUIRE_REAL_DATA=1
// (set it on every computer that should have real-data/). History is checked by scripts/check-history.js (a pre-push hook,
// app/README.md), and its own behaviour by history-check-finds-district-values.test.js. A failure names the file and the KIND of
// value, never the value.
test('nothing git would publish holds a value from real-data/', () => {
  const path = require('path');
  const fs = require('fs');
  const { execFileSync } = require('child_process');
  const { findRealData, needles, kindsIn, BINARY } = require('../../scripts/real-values');
  const root = path.join(__dirname, '..', '..');
  const realDir = findRealData(root);
  if (!realDir) {
    assert.notStrictEqual(process.env.GTI_REQUIRE_REAL_DATA, '1', 'GTI_REQUIRE_REAL_DATA=1 but no real-data/ was found (set GTI_REAL_DATA, or run in a checkout whose main checkout has one): the guard checked nothing');
    console.log('     NOTE: no real-data/ found, so this guard checked nothing (GTI_REQUIRE_REAL_DATA=1 makes that a failure)');
    return;
  }
  const list = needles(realDir, root);
  assert.ok(list.length > 0, 'real-data/ holds no value that differs from the sample: nothing to guard');
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => f && !BINARY.test(f) && fs.existsSync(path.join(root, f)));
  const hits = [];
  files.forEach((f) => { const kinds = kindsIn(fs.readFileSync(path.join(root, f), 'utf8'), list); if (kinds.length) hits.push(f + ' [' + kinds.join(', ') + ']'); });
  assert.ok(!hits.length, 'real values in files git would publish (kinds only, never the values):\n' + hits.join('\n'));
});
