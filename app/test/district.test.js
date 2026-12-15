// District settings (2026-12-15): the values that differ from one district to
// the next live in a "District settings" sheet next to the master record; with
// no such sheet the sample values are used.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

const plain = (x) => JSON.parse(JSON.stringify(x));
const districtFile = (app) => Object.values(app.gas.state.drive.files).find((f) => f.name === 'District settings' && !f.trashed);
const clearCache = (app) => Object.keys(app.gas.state.cache).forEach((k) => { delete app.gas.state.cache[k]; });
const values = (st) => Object.fromEntries(st.fields.map((f) => [f.key, f.value]));

test('no District settings sheet: the sample values, said plainly on Status and Management → District', () => {
  const app = makeApp({ as: ADMIN });
  const st = app.call('districtState').value;
  assert.strictEqual(st.source, 'sample');
  assert.deepStrictEqual(values(st), { emailDomain: 'nssk12.org', studentDigits: '6', staffDigits: '4' });
  assert.ok(st.fields.every((f) => f.value === f.sample && f.meaning));
  assert.deepStrictEqual(plain(app.call('status').value.district), { source: 'sample', problems: [], file: 'District settings' });
  assert.match(app.as(TECH).call('districtState').error, /admin/i);
  assert.match(app.as(TECH).call('saveDistrict', { studentDigits: '7' }).error, /admin/i);
});

test('saving makes the sheet next to the master record; one Log entry; nonsense and a lock-out are refused whole', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  [[{ studentDigits: '0' }, /number of digits from 1 to 20/], [{ studentDigits: '21' }, /1 to 20/], [{ staffDigits: 'four' }, /Staff ID digits/],
    [{ studentDigits: '7-6' }, /range such as 6-7/], [{ emailDomain: 'not a domain' }, /domain such as example\.org/],
    [{ emailDomain: 'other.org' }, /Your own address is not at other\.org/]].forEach(([c, re]) => {
    assert.match(app.call('previewDistrict', c).error, re, JSON.stringify(c));
    assert.match(app.call('saveDistrict', c).error, re);
  });
  assert.ok(!districtFile(app), 'nothing made');

  const p = app.call('previewDistrict', { studentDigits: '7', staffDigits: '4' }).value;
  assert.strictEqual(p.creates, true);
  assert.deepStrictEqual(plain(p.changes), [{ key: 'studentDigits', label: 'Student number digits', old: '6', 'new': '7' }]);
  assert.ok(p.before.student.total > 300 && p.before.student.wrong === 0, 'the F1 numbers are 6 digits');
  assert.strictEqual(p.after.student.wrong, p.after.student.total);
  assert.ok(p.before.staff.total > 10 && p.before.staff.wrong === 0, 'staff IDs are 4 digits');
  assert.ok(!districtFile(app), 'a preview makes nothing');

  const st = app.call('saveDistrict', { studentDigits: '6-7' }).value;
  assert.strictEqual(st.source, 'sheet');
  assert.strictEqual(values(st).studentDigits, '6-7');
  const file = districtFile(app);
  assert.strictEqual(file.getParents().next().getName(), 'Docs', 'next to the master record');
  assert.deepStrictEqual(app.gas.books[file.id].tab('Settings').map((r) => r.slice(0, 2)), [
    ['Setting', 'Value'], ['Email domain', 'nssk12.org'], ['Student number digits', '6-7'], ['Staff ID digits', '4']]);
  const log = app.rows('Log').filter((r) => r.action === 'District settings');
  assert.deepStrictEqual(log.map((r) => r['new']), ['Made the District settings sheet next to the master record', 'Student number digits: 6-7']);
  assert.strictEqual(new Set(log.map((r) => r.txId)).size, 1, 'one transaction');
  assert.strictEqual(app.call('status').value.district.source, 'sheet');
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

test('the sheet edited by hand: seen once the cache lapses; a nonsense value falls back to the sample and says so', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveDistrict', { staffDigits: '4-5' });
  const rows = app.gas.books[districtFile(app).id].tab('Settings');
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

test('a new district at another domain: with no sheet, FIRST_ADMIN\'s domain is the email domain', () => {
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

test('the email domain comes from the sheet: sign-in follows it', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveDistrict', {});
  const rows = app.gas.books[districtFile(app).id].tab('Settings');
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

// The guard Jake asked for in place of a clean-up script: when this computer
// has real-data/ (gitignored), nothing git would publish may hold a value from
// it: district values that differ from the sample, real OU names, or a pattern
// in real-data/never-public.txt. Without real-data/ there is nothing to check.
test('nothing git would publish holds a value from real-data/', () => {
  const path = require('path');
  const fs = require('fs');
  const { execFileSync } = require('child_process');
  const root = path.join(__dirname, '..', '..');
  const realFile = path.join(root, 'real-data', 'district.json');
  if (!fs.existsSync(realFile)) return;
  const real = JSON.parse(fs.readFileSync(realFile, 'utf8'));
  const sample = JSON.parse(fs.readFileSync(path.join(root, 'fixtures', 'district.sample.json'), 'utf8'));
  const sampleOus = new Set(fs.readFileSync(path.join(root, 'fixtures', 'gadmin-orgunits.json'), 'utf8').match(/"orgUnitPath":"\/[^"]*"/g).map((s) => s.slice(16, -1)));
  const needles = [];
  ['hostDomain', 'adBase', 'ssidStaff', 'ssidStudent'].forEach((k) => { if (real[k] && real[k] !== sample[k]) needles.push(real[k]); });
  if (real.adNetbios && real.adNetbios !== sample.adNetbios) needles.push(real.adNetbios + '\\'); // DOMAIN\user, also as JSON writes it (DOMAIN\\user)
  [...Object.values(real.ouRename || {}), ...(real.extraOUs || [])].forEach((p) => {
    const leaf = p.split('/').pop();
    if (!sampleOus.has(p) && ![...sampleOus].some((q) => q.split('/').pop() === leaf)) needles.push(p.includes('/') ? p : leaf);
  });
  const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A top-level OU name is often a plain phrase (Google Admin), so it counts only as a path: "/Name" or /Name/.
  const patterns = needles.map((n) => new RegExp(n.includes('/') || n.includes('=') || n.includes('.') || n.endsWith('\\') ? esc(n) : '/' + esc(n) + '["/]'));
  const listFile = path.join(root, 'real-data', 'never-public.txt');
  if (fs.existsSync(listFile)) {
    fs.readFileSync(listFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).forEach((l) => {
      patterns.push(l.startsWith('re:') ? new RegExp(l.slice(3)) : new RegExp(l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    });
  }
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => f && !/\.(png|jpe?g|gif|ico|pdf|zip|bundle)$/i.test(f) && fs.existsSync(path.join(root, f)));
  const hits = [];
  files.forEach((f) => {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    patterns.forEach((re) => { if (re.test(text)) hits.push(f + ': ' + re.source); });
  });
  assert.ok(!hits.length, 'real values in files git would publish:\n' + hits.join('\n'));
});
