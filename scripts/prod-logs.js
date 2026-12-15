#!/usr/bin/env node
// Reads the REAL copy's Apps Script log, safely, for Claude.
//
//   node scripts/prod-logs.js              the last 200 lines
//   node scripts/prod-logs.js 500          the last 500
//   node scripts/prod-logs.js 200 Audit    only lines containing "Audit"
//
// Why this is safe (app/SETUP.md, "Let Claude read the real copy's log"):
// 1. The app never logs a name, email, username, student number or staff ID:
//    Debug.write scrubs every line, people appear as HMAC tokens, and errors
//    from outside become references plus the shape of any quoted value. The
//    test suite proves it on fixture data (app/test/run.js, identity scan).
// 2. clasp here is signed in as Claude's own Google account ("ai"), which has
//    ONE right on the real copy: Logs Viewer on its Google Cloud project. It
//    can't open the Sheet, see the code, push, run or deploy; Google refuses.
// 3. Before reading, this script checks that the account still can't: if
//    `clasp list-deployments` on the real copy works, it refuses to go on.
// 4. This script runs clasp itself and prints only severity, time, function and
//    message, after scrubbing each line again with the app's own Core.scrub
//    plus a hostname rule (PDQ hostnames carry surnames). If that second pass
//    changes a line, the app let something through: the summary says so.
//
// Set up once by jbromberg: real-data/prod-logs/.clasp.json (scriptId and
// projectId of the real copy), and clasp on WSL signed in only as Claude's own
// test account, never as jbromberg or the tool account.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PROJECT = path.join(ROOT, 'real-data', 'prod-logs', '.clasp.json');
const USER = process.env.PROD_LOGS_CLASP_USER || ''; // a named clasp login; empty = clasp's default
const max = Math.max(1, Math.min(5000, Number(process.argv[2]) || 200));
const grep = process.argv[3] || '';

if (!fs.existsSync(PROJECT)) {
  console.log('Not set up: ' + path.relative(ROOT, PROJECT) + ' is missing. See app/SETUP.md, "Let Claude read the real copy\'s log".');
  process.exit(2);
}
const cfg = JSON.parse(fs.readFileSync(PROJECT, 'utf8'));
if (!cfg.projectId) { console.log('real-data/prod-logs/.clasp.json has no projectId (the real copy\'s Google Cloud project).'); process.exit(2); }

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'apps-script', 'Core.js'), 'utf8'), ctx, { filename: 'Core.js' });
const HOST = /\b[A-Z][A-Z0-9]{1,6}-[A-Z0-9][A-Z0-9-]{2,14}\b/g;
const TOKEN = /^(S\d\d|T)-[A-Z2-9]{5}$/; // the app's own person tokens (Debug.token)
const clean = (text) => ctx.Core.scrub(text).replace(HOST, (h) => (TOKEN.test(h) ? h : '<hostname>'));
// clasp prints "SEVERITY  2026-12-15T02:00:04 function  message"; only the message is scrubbed.
const LINE = /^(\S+\s+\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\s+\S+\s+)(.*)$/;
const cleanLine = (l) => { const m = LINE.exec(l); return m ? m[1] + clean(m[2]) : clean(l); };

const clasp = (args) => spawnSync('clasp', (USER ? ['--user', USER] : []).concat(['--project', PROJECT], args), {
  encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000,
  stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { NO_COLOR: '1', FORCE_COLOR: '0' })
});

// The account must NOT be able to see the real copy's script. If it can, it
// could also change the code, so stop before reading anything.
const probe = clasp(['list-deployments']);
if (probe.status === 0) {
  console.log('Stopped: the account clasp is signed in as can open the real copy\'s script. Claude\'s account must have only Logs Viewer on its Cloud project. Remove it from the script and the Sheet, or sign clasp in as Claude\'s test account (app/SETUP.md).');
  process.exit(3);
}

const r = clasp(['tail-logs']);
if (r.status !== 0) {
  // clasp's own error text can echo request details; print only its scrubbed first line.
  console.log('clasp failed (exit ' + r.status + '): ' + clean(String(r.stderr || r.stdout || r.error || '').split('\n')[0]).slice(0, 300));
  process.exit(1);
}

let changed = 0;
const out = String(r.stdout).split('\n')
  .filter((l) => l.trim() && !/^PAST /.test(l))
  .map((l) => { l = l.replace(/\u001b\[[0-9;]*m/g, '').trimEnd(); const c = cleanLine(l); if (c !== l) changed += 1; return c; })
  .filter((l) => !grep || l.indexOf(grep) >= 0)
  .slice(-max);
out.forEach((l) => console.log(l));
console.log('-- ' + out.length + ' lines' + (changed ? '; WARNING: the local filter changed ' + changed + ' line(s), so the app logged something it should not have. Fix it in the app (Debug.write callers or Core.scrub).' : '; the local filter changed nothing.'));
