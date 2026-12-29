#!/usr/bin/env node
'use strict';
// Fails when a commit that is about to be published holds a real district value (a value from real-data/, see scripts/real-values.js)
// in any file it adds, in any of those commits, not only in the newest one: a value removed again is still in history, and history is
// what a push publishes. No dependencies. It never prints a value, only the commit, the path and the KIND of value.
//
//   node scripts/check-history.js                 every blob in origin/main..HEAD (what a push of HEAD to GitHub would add)
//   node scripts/check-history.js upstream/main   every blob in upstream/main..HEAD
//   node scripts/check-history.js a..b            every blob in that range
//   node scripts/check-history.js --pre-push <remote> [<url>]    as a git pre-push hook (reads the refs git pushes from stdin). It guards the
//                                                  public remote only: a URL that is not github.com is skipped, unless GTI_CHECK_ALL_REMOTES=1.
//
// Exit codes: 0 clean (or no real-data/ and not required), 1 a real value found, 2 the range could not be read, 3 no real-data/ here and
// GTI_REQUIRE_REAL_DATA=1 (a check that cannot run is a failure, not a pass). Install the hook: app/README.md, "Pre-push check".
// Pictures are not read (they are not text); how the README screenshots are kept clean is in app/README.md.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { findRealData, needles, kindsIn, BINARY } = require('./real-values');

const root = path.join(__dirname, '..');
const git = (args, input) => execFileSync('git', args, { cwd: root, encoding: 'latin1', input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'] });
const ZERO = /^0+$/;

function ranges(argv) {
  if (argv[0] === '--pre-push') {
    const remote = argv[1] || 'origin';
    const out = [];
    fs.readFileSync(0, 'utf8').split('\n').filter(Boolean).forEach((line) => {
      const [, local, , remoteSha] = line.split(' ');
      if (!local || ZERO.test(local)) return; // a deleted branch adds nothing
      let base = remoteSha && !ZERO.test(remoteSha) ? remoteSha : remote + '/main';
      try { git(['rev-parse', '--verify', '--quiet', base + '^{commit}']); } catch (e) { base = remote + '/main'; } // the remote's tip is not here: its main
      try { git(['rev-parse', '--verify', '--quiet', base + '^{commit}']); out.push(base + '..' + local); } catch (e) { out.push(local); } // no remote main at all: the whole history
    });
    return out;
  }
  const a = argv[0] || 'origin/main';
  return [a.includes('..') ? a : a + '..HEAD'];
}

function check(range, list) {
  // Every blob the range adds (git's own list of the objects a push would send), and the commit that first added each one.
  const blobs = new Map();
  git(['rev-list', '--objects', range]).split('\n').forEach((l) => {
    const sp = l.indexOf(' ');
    if (sp > 0) blobs.set(l.slice(0, sp), { path: l.slice(sp + 1), commit: '' });
  });
  git(['log', '-m', '--raw', '-r', '--no-abbrev', '--format=commit %h', range]).split('\n').reduce((cur, l) => {
    if (l.startsWith('commit ')) return l.slice(7);
    const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\t/.exec(l);
    if (m && blobs.has(m[1])) blobs.get(m[1]).commit = cur.slice(0, 8); // log runs newest first, so the oldest commit wins
    return cur;
  }, '');
  const hits = [];
  let read = 0, skipped = 0;
  const shas = [...blobs.keys()];
  const types = git(['cat-file', '--batch-check'], shas.join('\n') + '\n').split('\n').filter(Boolean).map((l) => l.split(' '));
  types.forEach(([sha, type]) => {
    if (type !== 'blob') return;
    const b = blobs.get(sha);
    if (BINARY.test(b.path)) { skipped++; return; }
    read++;
    const kinds = kindsIn(git(['cat-file', 'blob', sha]), list);
    if (kinds.length) hits.push((b.commit || '?') + ' ' + b.path + ' [' + kinds.join(', ') + ']');
  });
  return { hits, read, skipped };
}

function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--pre-push' && argv[2] && !/github\.com/i.test(argv[2]) && process.env.GTI_CHECK_ALL_REMOTES !== '1') {
    console.error('check-history: ' + argv[1] + ' is not on GitHub (the public copy), so its history is not checked here (GTI_CHECK_ALL_REMOTES=1 checks every remote).');
    return 0;
  }
  const realDir = findRealData(root);
  if (!realDir) {
    if (process.env.GTI_REQUIRE_REAL_DATA === '1') { console.error('check-history: no real-data/ here (set GTI_REAL_DATA, or run it where the main checkout is), so nothing could be checked. Not pushing.'); return 3; }
    console.error('check-history: NOTE no real-data/ on this computer, so nothing was checked (GTI_REQUIRE_REAL_DATA=1 makes this a failure).');
    return 0;
  }
  const list = needles(realDir, root);
  let bad = 0;
  for (const range of ranges(argv)) {
    let r;
    try { r = check(range, list); } catch (e) { console.error('check-history: could not read ' + range + ': ' + String(e.stderr || e.message).split('\n')[0]); return 2; }
    console.log('check-history: ' + range + ': ' + r.read + ' file version(s) checked' + (r.skipped ? ', ' + r.skipped + ' picture/binary file(s) not read' : '') + ', ' + list.length + ' value patterns.');
    r.hits.forEach((h) => console.log('  FOUND ' + h));
    bad += r.hits.length;
  }
  if (bad) console.error('check-history: ' + bad + ' file version(s) hold a real district value. The values are not printed. Do not push; ask the owner (history is rewritten only by the owner).');
  return bad ? 1 : 0;
}

process.exitCode = main();
