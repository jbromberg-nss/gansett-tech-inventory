// appsscript.json decides who can open the page, whose account the script runs as, which Google services it may call and the time zone of every
// date. A wrong line here is not a failing page: the page still opens, as the visitor, or to anyone, or without the mail it needs. Nothing else
// in the suite reads the file, so this does. The scopes the code needs are worked out from the code itself (which services and Google URLs it
// uses), so adding a feature that needs a new scope fails here until the manifest has it.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'apps-script');
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'appsscript.json'), 'utf8'));
// What goes to Google: every file but the fakes (they only run on a test copy, whose own manifest is made by app/test-copy/build.js).
const files = fs.readdirSync(DIR).filter((f) => /\.js$/.test(f) && !/^Fake/.test(f));
const code = files.map((f) => fs.readFileSync(path.join(DIR, f), 'utf8')).join('\n');
const A = 'https://www.googleapis.com/auth/';

test('the script runs as the account that deployed it and only the district\'s own domain can open the page', () => {
  assert.strictEqual(manifest.webapp.executeAs, 'USER_DEPLOYING', 'appsscript.json webapp.executeAs must be USER_DEPLOYING (the tool account): "USER_ACCESSING" makes every visitor the account the script runs as');
  assert.strictEqual(manifest.webapp.access, 'DOMAIN', 'appsscript.json webapp.access must be DOMAIN (anyone in the district\'s Google domain; the page itself lets in only technicians): not ANYONE or ANYONE_ANONYMOUS');
});

test('the time zone of every school day is the district\'s, and the runtime is V8', () => {
  assert.strictEqual(manifest.timeZone, 'America/New_York', 'appsscript.json timeZone: dates, quiet windows and the 2 a.m. copies follow it');
  assert.strictEqual(manifest.runtimeVersion, 'V8');
  assert.strictEqual(manifest.exceptionLogging, 'STACKDRIVER', 'the execution log (Debug.write, the log reader of SETUP) needs Stackdriver logging');
});

test('the manifest asks for every scope the code needs', () => {
  const have = manifest.oauthScopes;
  const need = [
    [/\bSpreadsheetApp\b|\bSheets\.Spreadsheets\b/, 'spreadsheets', 'it reads and writes the master record'],
    [/\bDriveApp\b/, 'drive', 'it uses Drive (archives, imports, exports)'],
    [/\bScriptApp\b/, 'script.scriptapp', 'it makes its own timed triggers'],
    [/\bUrlFetchApp\b/, 'script.external_request', 'it calls Google Admin, PDQ, Meraki, IIQ and Dell'],
    [/\bMailApp\b/, 'script.send_mail', 'it emails the alert addresses'],
    [/\bSession\.get(Effective|Active)User\b/, 'userinfo.email', 'it asks who is signed in'],
    [/\/devices\/chromeos|chromeosdevices/, 'admin.directory.device.chromeos', 'it reads and writes Chromebooks'],
    [/['"`]\/users\b|\/users\//, 'admin.directory.user.readonly', 'it reads users'],
    [/\/orgunits/, 'admin.directory.orgunit.readonly', 'it lists OUs (read only: it creates none, rules 47 and 52)']
  ];
  need.forEach(([re, scope, why]) => {
    if (!re.test(code)) return; // the code no longer uses it: an extra scope is checked below
    assert.ok(have.includes(A + scope), 'appsscript.json oauthScopes lacks ' + A + scope + ': ' + why + '; Google refuses the call, in the real copy only');
  });
});

test('the manifest asks for no scope that changes users, and lists none twice', () => {
  const unused = manifest.oauthScopes.filter((s) => /admin\.directory\./.test(s));
  unused.forEach((s) => assert.ok(!/admin\.directory\.user$/.test(s), 'appsscript.json asks to change users (' + s + '): the tool only reads them (ADR 0003)'));
  assert.ok(manifest.oauthScopes.every((s) => /^https:\/\/www\.googleapis\.com\/auth\//.test(s)), 'every scope is a Google scope URL');
  assert.strictEqual(new Set(manifest.oauthScopes).size, manifest.oauthScopes.length, 'a scope is listed twice');
});

test('the Sheets advanced service is switched on under the name the code uses', () => {
  assert.ok(/\bSheets\.Spreadsheets\b/.test(code), 'the code uses Sheets.Spreadsheets');
  const services = (manifest.dependencies && manifest.dependencies.enabledAdvancedServices) || [];
  const sheets = services.find((s) => s.userSymbol === 'Sheets');
  assert.ok(sheets, 'appsscript.json dependencies.enabledAdvancedServices has no "Sheets" service: Store.commit would fail with "Sheets is not defined"');
  assert.strictEqual(sheets.serviceId, 'sheets');
  assert.strictEqual(sheets.version, 'v4');
});
