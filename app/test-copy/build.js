// Builds the test copy in app/build/test-copy/: the app's own files, plus
// TestCopy.js and FixtureData.html (the F1 fixtures as JSON, read only by
// setupTestCopy, so they cost nothing on ordinary calls). Push it with clasp
// from that folder; .clasp.json there names the test copy's project.
// With real-data/fixtures and real-data/district.json on this computer, the
// test copy gets those (build/ is gitignored); otherwise the sample set.
//
//   node app/test-copy/build.js && (cd app/build/test-copy && clasp push -f)
'use strict';

const fs = require('fs');
const path = require('path');
const fixtures = require('../local/fixtures');

const SRC = path.join(__dirname, '..', 'apps-script');
const OUT = path.join(__dirname, '..', 'build', 'test-copy');

fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) {
  if (/\.(js|html|json)$/.test(f) && f !== '.clasp.json') fs.unlinkSync(path.join(OUT, f));
}
for (const f of fs.readdirSync(SRC)) {
  if (f === 'appsscript.json') {
    // The test copy never calls a real system (setupTestCopy refuses SERVICES=real),
    // so it asks for no Google Admin or outside-call permission.
    const m = JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
    m.oauthScopes = m.oauthScopes.filter((s) => !/admin\.directory|external_request/.test(s));
    m.dependencies.enabledAdvancedServices = m.dependencies.enabledAdvancedServices.filter((s) => s.serviceId !== 'admin');
    fs.writeFileSync(path.join(OUT, f), JSON.stringify(m, null, 2) + '\n');
  } else if (/\.(js|html)$/.test(f)) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
}
fs.copyFileSync(path.join(__dirname, 'TestCopy.js'), path.join(OUT, 'TestCopy.js'));

const set = fixtures.pick();
const fx = fixtures.load(set.dir);
const district = {};
['emailDomain', 'studentDigits', 'staffDigits'].forEach((k) => { district[k] = set.district[k]; });
const data = { fakes: fx.fakes, rows: { techs: fx.rows.techs, devices: fx.rows.devices }, district: set.real ? district : null,
  schools: set.real ? null : JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'fixtures', 'district.sample.json'), 'utf8')).schools };
fs.writeFileSync(path.join(OUT, 'FixtureData.html'), JSON.stringify(data));

const kb = (f) => Math.round(fs.statSync(path.join(OUT, f)).size / 1024);
console.log((set.real ? 'District values and fixtures from real-data/. ' : 'Sample district values and fixtures. ') + 'Built ' + OUT + ': ' + fs.readdirSync(OUT).filter((f) => !f.startsWith('.')).length + ' files, FixtureData.html ' + kb('FixtureData.html') + ' KB.');
