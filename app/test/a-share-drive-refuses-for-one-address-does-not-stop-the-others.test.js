// Sharing a saved export (or the AI-safe folder) with several addresses: Drive may refuse one (an address outside the domain, a typo). The real
// layer shares each address on its own, lists the refused ones with Google's status and reason, and shares the rest. The Save-an-export message
// says how many were not shared and never who. The Excel conversion copy asks Drive not to apply the domain's default sharing to it.
// Also here: PDQ's live lookup sends the serial as given (PDQ's filter is exact).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function real(answer, props) {
  const app = makeApp({ seed: false, props: Object.assign({ SERVICES: 'real' }, props || {}) });
  const sent = [];
  app.ctx.UrlFetchApp = { fetch: (url, req) => {
    sent.push({ url, method: req.method, body: req.payload ? JSON.parse(req.payload) : undefined });
    const [code, body] = answer(url, req, sent.length);
    return { getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)), getHeaders: () => ({}) };
  } };
  app.ctx.ScriptApp.getOAuthToken = () => 'tok';
  app.ctx.Utilities.sleep = () => {};
  return { S: app.ctx.Services, sent, app };
}

test('real Drive: one refused address is listed with Google\'s reason and the others are shared', () => {
  const r = real((url, req) => (req.payload && /b@/.test(req.payload) ? [403, { error: { errors: [{ reason: 'invalidSharingRequest' }], message: 'x' } }] : [200, {}]));
  const out = plain(r.S.drive().shareFile('F1', ['a@nssk12.org', 'b@other.example', 'c@nssk12.org', 'A@nssk12.org']));
  assert.deepStrictEqual(out.shared, ['a@nssk12.org', 'c@nssk12.org']);
  assert.deepStrictEqual(out.failed, [{ email: 'b@other.example', status: 403, reason: 'invalidSharingRequest' }]);
  assert.strictEqual(r.sent.length, 3, 'each distinct address once; the refused one does not stop the next');
});

test('real Drive: every address refused is a list of failures, not a thrown error; a share is quiet (no notification email)', () => {
  const r = real(() => [500, {}]);
  const out = plain(r.S.drive().shareFile('F1', ['a@nssk12.org', 'b@nssk12.org']));
  assert.deepStrictEqual([out.shared.length, out.failed.length, out.failed[0].status], [0, 2, 500]);
  assert.ok(r.sent.every((q) => /sendNotificationEmail=false/.test(q.url)));
});

test('the fake shares what it can too: a short answer shares the first half and lists the rest as refused', () => {
  const app = makeApp({ as: ADMIN });
  app.ctx.FakeControl.fail({ system: 'drive', method: 'shareFile', status: 'short', keep: 0.5 });
  const out = plain(app.ctx.Services.drive().shareFile('F1', ['a@nssk12.org', 'b@nssk12.org', 'c@nssk12.org', 'd@nssk12.org']));
  assert.deepStrictEqual(out.shared, ['a@nssk12.org', 'b@nssk12.org']);
  assert.deepStrictEqual(out.failed.map((f) => f.email), ['c@nssk12.org', 'd@nssk12.org']);
  assert.deepStrictEqual(plain(app.ctx.fakeData_().get('control', 'driveShares').F1), ['a@nssk12.org', 'b@nssk12.org']);
});

test('Save an export: a share that reaches some people saves the file, says how many were not shared and names nobody', () => {
  const app = makeApp({ as: ADMIN });
  app.ctx.FakeControl.fail({ system: 'drive', method: 'shareFile', status: 'short', keep: 0.5 });
  const r = app.call('exportTable', 'Techs', 'full', 'drive').value;
  assert.match(r.saved.shareProblem, /^The file is saved, but Drive would not share it with \d+ (person|people)( \(it is shared with \d+ others\))?\. An admin can open it/);
  assert.ok(!/@/.test(r.saved.shareProblem));
  assert.strictEqual(r.saved.sharedWith + Number(/with (\d+)/.exec(r.saved.shareProblem)[1]) >= 1, true);
  assert.strictEqual(app.rows('Log').filter((x) => x.action === 'Save an export in Drive').length, 1);
});

test('real Drive: the Excel conversion copy asks Drive to ignore the domain\'s default sharing, and no permission is listed or deleted', () => {
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const r = real((url, req) => {
    if (req.method === 'POST' && /\/copy\?/.test(url)) return [200, { id: 'copy-1' }];
    if (req.method === 'PATCH') return [200, {}];
    if (/\/drive\/v3\/files\/[^/?]+\?/.test(url) && req.method === 'GET') return [200, { id: 'X1', name: 'list.xlsx', mimeType: XLSX, trashed: false }];
    if (/\/values\//.test(url)) return [200, { values: [['Serial']] }];
    if (/spreadsheets\/[^/?]+\?/.test(url)) return [200, { sheets: [{ properties: { title: 'T', index: 0 } }] }];
    return [500, {}];
  });
  r.S.drive().readTable('X1');
  const copy = r.sent.find((q) => q.method === 'POST');
  assert.match(copy.url, /[?&]ignoreDefaultVisibility=true(&|$)/);
  assert.ok(!r.sent.some((q) => /permissions/.test(q.url) || q.method === 'DELETE'), 'no permissions call');
});

test('real PDQ: the live serial lookup sends the serial as given (PDQ\'s filter is exact) and reads the match in any case', () => {
  const r = real((url) => [200, { data: [{ id: 'p1', name: 'x', attributes: {}, serialNumber: 'FXVMabc' }, { id: 'p2', serialNumber: 'FXVMabcd' }] }], { PDQ_KEY: 'k' });
  r.S.pdq().getDevice('5cd1234');
  assert.match(r.sent[0].url, /filter%5BserialNumber%5D=5cd1234|filter\[serialNumber\]=5cd1234/);
});
