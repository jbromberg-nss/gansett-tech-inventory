// A Google API the script calls with UrlFetchApp or an advanced-service symbol must be switched on by the manifest: in a default Cloud project
// an API is enabled only by adding its service ("The API is enabled automatically when you add the service"), and a call to an API that is
// not enabled is answered 403 accessNotConfigured. This reads the code, so a new API cannot be called without the manifest (and this table) knowing.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..');
const DIR = path.join(APP, 'apps-script');
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'appsscript.json'), 'utf8'));
const setup = fs.readFileSync(path.join(APP, 'SETUP.md'), 'utf8');

// host -> the advanced service that turns its API on, and the scope its calls need (a prefix of the manifest's oauthScopes)
const HOSTS = {
  'admin.googleapis.com': { serviceId: 'admin', symbol: 'AdminDirectory', scope: 'https://www.googleapis.com/auth/admin.directory.device.chromeos', label: 'Admin SDK API' },
  'www.googleapis.com/drive': { serviceId: 'drive', symbol: 'Drive', scope: 'https://www.googleapis.com/auth/drive', label: 'Google Drive API' },
  'sheets.googleapis.com': { serviceId: 'sheets', symbol: 'Sheets', scope: 'https://www.googleapis.com/auth/spreadsheets', label: 'Google Sheets API' }
};

function code(file) {
  return fs.readFileSync(path.join(DIR, file), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
}
const files = fs.readdirSync(DIR).filter((f) => /\.js$/.test(f) && !/^Fake/.test(f) && !/^TestCopy/.test(f));
const on = (manifest.dependencies.enabledAdvancedServices || []).map((s) => s.serviceId);

test('every Google API address in the code is one this test knows, and the manifest turns that API on', () => {
  const used = {};
  files.forEach((f) => {
    (code(f).match(/https:\/\/[a-z0-9.\-]+\.[a-z]{2,}[^'"` )]*/gi) || []).forEach((u) => {
      const host = u.replace(/^https:\/\//, '').split(/[/?#]/)[0];
      if (!/(googleapis|google)\.com$/.test(host)) return;
      const hit = Object.keys(HOSTS).filter((k) => (host + u.replace(/^https:\/\/[^/]+/, '')).indexOf(k) === 0)[0];
      assert.ok(hit, f + ' calls ' + u + ', which this test has no row for: add the API to the manifest (enabledAdvancedServices and its scope) and to HOSTS here');
      used[hit] = f;
    });
  });
  assert.deepStrictEqual(Object.keys(used).sort(), Object.keys(HOSTS).sort(), 'every row of HOSTS is used by the code (a row nobody calls should go)');
  Object.keys(used).forEach((k) => {
    assert.ok(on.indexOf(HOSTS[k].serviceId) >= 0, used[k] + ' calls ' + k + ' but the manifest does not enable the "' + HOSTS[k].serviceId + '" service (' + on.join(', ') + ')');
    assert.ok(manifest.oauthScopes.indexOf(HOSTS[k].scope) >= 0, 'the manifest lacks the scope ' + HOSTS[k].scope);
  });
});

test('every advanced-service symbol the code uses (Sheets., Drive., AdminDirectory.) is enabled by the manifest', () => {
  const symbols = {};
  files.forEach((f) => {
    const src = code(f);
    ['Sheets', 'Drive', 'AdminDirectory'].forEach((sym) => { if (new RegExp('(^|[^\\w.])' + sym + '\\.[A-Z]').test(src)) symbols[sym] = f; });
  });
  Object.keys(symbols).forEach((sym) => {
    const row = manifest.dependencies.enabledAdvancedServices.filter((s) => s.userSymbol === sym)[0];
    assert.ok(row, symbols[sym] + ' uses ' + sym + ' but the manifest has no such advanced service');
  });
});

test('each enabled service has a symbol, a service id and a version, and SETUP.md names it so the owner can check the Services list', () => {
  manifest.dependencies.enabledAdvancedServices.forEach((s) => {
    assert.ok(s.userSymbol && s.serviceId && s.version, JSON.stringify(s));
    assert.ok(setup.indexOf('`' + s.userSymbol + '`') >= 0, 'SETUP.md never names the ' + s.userSymbol + ' service');
  });
  Object.keys(HOSTS).forEach((k) => assert.ok(setup.indexOf(HOSTS[k].label) >= 0, 'SETUP.md never names the ' + HOSTS[k].label));
});

test('the test copy asks for no Google Admin permission and does not switch the Admin SDK on', () => {
  const build = fs.readFileSync(path.join(APP, 'test-copy', 'build.js'), 'utf8');
  assert.match(build, /admin\\\.directory\|external_request/);
  assert.match(build, /serviceId !== 'admin'/);
});

test('the tool asks for the read-only OU scope only: it never creates an OU', () => {
  assert.ok(manifest.oauthScopes.indexOf('https://www.googleapis.com/auth/admin.directory.orgunit.readonly') >= 0);
  assert.ok(manifest.oauthScopes.indexOf('https://www.googleapis.com/auth/admin.directory.orgunit') < 0);
  const gadmin = fs.readFileSync(path.join(DIR, 'RealServices.js'), 'utf8');
  assert.ok(!/insertOrgUnit|method:\s*'POST'.*orgunits|g\('POST', '\/customer\/my_customer\/orgunits/.test(gadmin), 'no call creates an OU');
  assert.ok(!/ROLE_TEST_OU_PARENT/.test(fs.readFileSync(path.join(DIR, 'RoleTest.js'), 'utf8')));
});
