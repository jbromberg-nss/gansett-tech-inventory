// What the page says when a call fails: a call that timed out is a warning (the server may still finish), a lost network or an expired
// Google sign-in is one calm notice however many calls hit it, and anything else is the server's own message with the change named.
// Pure parts cut out of Index.html and run with a fake page.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
function slice(from, to) {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a > 0 && b > a, 'Index.html no longer has ' + from.trim());
  return html.slice(a, b);
}

// A page with just enough DOM: a #toasts box that notices are appended to, and a toast() that records what it is asked to show.
function makePage() {
  const shown = [], builds = [];
  const box = { children: [], appendChild(x) { x.isConnected = true; x.parent = box; this.children.push(x); } };
  const ctx = {
    esc: (v) => String(v == null ? '' : v),
    $: () => box,
    document: { createElement: () => ({ attrs: {}, className: '', innerHTML: '', setAttribute(k, v) { this.attrs[k] = v; }, remove() { this.isConnected = false; box.children = box.children.filter((c) => c !== this); } }) },
    toast(text, isErr, doing, warn) { shown.push({ text, isErr: !!isErr, warn: !!warn, doing }); },
    buildCheck() { builds.push(1); }, // the page asks whether a new version is out after a failed call (Build.js)
    Date,
  };
  vm.createContext(ctx);
  const code = slice('  // One notice for a problem', '  document.addEventListener(\'click\', function (ev) {\n    if (!ev.target.closest || !ev.target.closest(\'[data-reload]\'))');
  vm.runInContext(code + '; this.problem = problem; this.fail = fail; this.clearNotice = clearNotice; this.problemText = problemText;', ctx);
  return { ctx, shown, box, builds };
}

test('a timed-out call is a warning that names the change and says it may still finish, not a red error with a report button', () => {
  const { ctx, shown } = makePage();
  const e = new Error('This is taking longer than usual. It may still finish: check the Log before you try again.');
  e.timeout = true;
  ctx.problem(e, 'assign', 'FXNKZQY: Assigned to Nelson');
  assert.strictEqual(shown.length, 1);
  assert.strictEqual(shown[0].isErr, false);
  assert.strictEqual(shown[0].warn, true);
  assert.match(shown[0].text, /^FXNKZQY: Assigned to Nelson: This is taking longer than usual/);
});

test('nine calls failing for a lost network make one notice in plain words, not nine toasts of raw text', () => {
  const { ctx, shown, box } = makePage();
  for (let i = 0; i < 9; i++) ctx.problem(new Error('NetworkError: Connection failure due to HTTP 0'), 'loading');
  assert.strictEqual(shown.length, 0, 'no toast');
  assert.strictEqual(box.children.length, 1, 'one notice');
  assert.match(box.children[0].innerHTML, /Can\u2019t reach the server\. Check the network, then reload\./);
  assert.doesNotMatch(box.children[0].innerHTML, /NetworkError|HTTP 0/);
  for (const raw of ['Failed to fetch', 'Load failed']) ctx.problem(new Error(raw), 'loading');
  assert.strictEqual(box.children.length, 1, 'the other browsers\' words for it join the same notice');
});

test('the network notice goes when a call works again and none has failed for 5 seconds; a call that happens to work in the middle of an outage does not clear it', () => {
  let t = 1000;
  const { ctx, box } = makePage();
  ctx.Date = { now: () => t };
  vm.runInContext('Date = this.Date', ctx);
  ctx.problem(new Error('NetworkError: Connection failure due to HTTP 0'), 'x');
  t += 1500; ctx.clearNotice('offline');
  assert.strictEqual(box.children.length, 1, 'one call worked 1.5 s after another failed: the outage is not over');
  t += 6000; ctx.clearNotice('offline');
  assert.strictEqual(box.children.length, 0, 'quiet for 5 s and a call worked: the notice goes');
});

test('an expired Google sign-in is one notice that says to reload and sign in again, and stays; the raw Apps Script text never shows', () => {
  const { ctx, shown, box } = makePage();
  for (let i = 0; i < 4; i++) ctx.problem(new Error('ScriptError: Authorization is required to perform that action.'), 'opening a device');
  assert.strictEqual(shown.length, 0);
  assert.strictEqual(box.children.length, 1);
  const n = box.children[0];
  assert.match(n.innerHTML, /Your Google sign-in expired\. Reload the page to sign in again\. Your last change was not saved\./);
  assert.match(n.innerHTML, /data-reload/, 'a Reload button');
  assert.doesNotMatch(n.innerHTML, /Authorization is required/);
  ctx.clearNotice('expired');
  assert.strictEqual(box.children.length, 1, 'a working call does not take it away: only a reload does');
});

test('a count of 401 devices is not an expired session', () => {
  const { ctx, shown, box } = makePage();
  ctx.problem(new Error('Not saved: 401 devices need a room.'), 'bulk');
  assert.strictEqual(box.children.length, 0);
  assert.strictEqual(shown.length, 1);
});

test('any other failure shows the server\'s own message in red, with the change that was not saved named first when the page knows it', () => {
  const { ctx, shown } = makePage();
  ctx.problem(new Error('Busy: another change is being saved. Try again.'), 'assign', 'FXNKZQY: Assigned to Nelson');
  ctx.problem(new Error('Something went wrong (ref 3f9a2).'), 'loading');
  assert.strictEqual(shown[0].text, 'Not saved (FXNKZQY: Assigned to Nelson): Busy: another change is being saved. Try again.');
  assert.strictEqual(shown[0].isErr, true);
  assert.strictEqual(shown[1].text, 'Something went wrong (ref 3f9a2).');
  assert.strictEqual(shown[1].doing, 'loading');
});

test('a Rollover run that stops says the same plain words for a lost network or an expired sign-in', () => {
  const { ctx } = makePage();
  assert.match(ctx.problemText(new Error('NetworkError: Connection failure due to HTTP 0')), /^Can\u2019t reach the server/);
  assert.match(ctx.problemText(new Error('ScriptError: Authorization is required to perform that action.')), /^Your Google sign-in expired/);
  assert.strictEqual(ctx.problemText(new Error('Simulated outage')), 'Simulated outage');
});

test('the toasts are announced to a screen reader, and the same toast text twice shows once', () => {
  assert.match(html, /<div class="toasts" id="toasts" role="status" aria-live="polite">/);
  assert.match(html, /x\.getAttribute\('data-text'\) === text && x\.className === cls/);
});

test('a failed call makes the page ask once whether a new version is out, since a call that fails after a deployment is often that', () => {
  const { ctx, builds } = makePage();
  ctx.problem(new Error('Something went wrong (ref 3f9a2).'), 'loading');
  assert.strictEqual(builds.length, 1);
});
