// scripts/check-history.js (the pre-push check) and scripts/real-values.js: a district value anywhere in the commits a push would add is
// found, also when a later commit removed it; only the commit, the path and the KIND are printed, never the value; where there is no
// real-data/ the check fails when it is required instead of passing; real-data/ is found from a worktree. Everything here is made up:
// a throwaway repository and a throwaway real-data/ with invented values (review 2, B2, M1, m6).
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const VALUES = { host: 'ad.fake-district.example', netbios: 'FAKEDOM', ou: 'Zebra Annex', secret: 'SECRET-123', line: 'purple-elephant-id' };
const ENV = Object.assign({}, process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.org', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.org' });
delete ENV.GTI_REAL_DATA; delete ENV.GTI_REQUIRE_REAL_DATA;

const run = (cwd, cmd, args, env, input) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: Object.assign({}, ENV, env || {}), input });
const git = (cwd, ...args) => { const r = run(cwd, 'git', args); assert.strictEqual(r.status, 0, 'git ' + args.join(' ') + ': ' + r.stderr); return r.stdout.trim(); };

// A repository with the two scripts and the two sample files they read, and an invented real-data/ beside it.
function made() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gti-history-'));
  const repo = path.join(dir, 'repo'), real = path.join(dir, 'real');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'fixtures'));
  fs.mkdirSync(real);
  ['check-history.js', 'real-values.js'].forEach((f) => fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(repo, 'scripts', f)));
  ['district.sample.json', 'gadmin-orgunits.json'].forEach((f) => fs.copyFileSync(path.join(ROOT, 'fixtures', f), path.join(repo, 'fixtures', f)));
  const sample = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'district.sample.json'), 'utf8'));
  fs.writeFileSync(path.join(real, 'district.json'), JSON.stringify(Object.assign({}, sample, { hostDomain: VALUES.host, adNetbios: VALUES.netbios, extraOUs: [VALUES.ou] })));
  fs.writeFileSync(path.join(real, 'never-public.txt'), '# invented\n' + VALUES.line + '\nre:' + VALUES.secret.replace('123', '\\d{3}') + '\n');
  git(repo, 'init', '-q', '-b', 'main');
  const commit = (name, files) => { Object.keys(files).forEach((f) => { if (files[f] === null) fs.rmSync(path.join(repo, f)); else fs.writeFileSync(path.join(repo, f), files[f]); }); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', name); return git(repo, 'rev-parse', 'HEAD'); };
  return { dir, repo, real, commit, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const check = (w, args, env, input) => run(w.repo, process.execPath, [path.join(w.repo, 'scripts', 'check-history.js')].concat(args || []), Object.assign({ GTI_REAL_DATA: w.real }, env || {}), input);
const said = (r) => r.stdout + r.stderr;
const noValues = (r) => Object.values(VALUES).forEach((v) => assert.ok(said(r).indexOf(v.replace('123', '')) < 0, 'a real value was printed'));

test('a value that a later commit removed again is found in history, with the commit, the path and the kind only', () => {
  const w = made();
  try {
    const c1 = w.commit('clean', { 'readme.txt': 'nothing here\n' });
    git(w.repo, 'update-ref', 'refs/remotes/origin/main', c1);
    const c2 = w.commit('adds', { 'a.txt': 'host ' + VALUES.host + '\n', 'b.txt': 'user ' + VALUES.netbios + '\\jsmith\n', 'c.txt': '/' + VALUES.ou + '/Students\n', 'd.txt': VALUES.secret.replace('123', '456') + ' ' + VALUES.line + '\n', 'ok.txt': 'fine\n' });
    w.commit('removes', { 'a.txt': null, 'b.txt': null, 'c.txt': null, 'd.txt': null });
    assert.strictEqual(run(w.repo, 'git', ['grep', '-q', VALUES.host, 'HEAD', '--']).status, 1, 'the newest commit is clean: only the history holds the values');
    const r = check(w);
    assert.strictEqual(r.status, 1, said(r));
    const lines = r.stdout.split('\n').filter((l) => /FOUND/.test(l));
    assert.deepStrictEqual(lines.map((l) => l.replace(/^\s*FOUND \S+ /, '')).sort(), [
      'a.txt [hostDomain]', 'b.txt [adNetbios]', 'c.txt [OU]', 'd.txt [never-public line 2, never-public line 3]'], said(r));
    assert.ok(lines.every((l) => l.indexOf('FOUND ' + c2.slice(0, 8) + ' ') >= 0), 'each names the commit that added it');
    assert.ok(!/ok\.txt/.test(r.stdout), 'a clean file is not listed');
    noValues(r);
  } finally { w.cleanup(); }
});

test('only what the push would add is read: a value already in the remote\'s main is not found again, a range can be given', () => {
  const w = made();
  try {
    w.commit('clean', { 'readme.txt': 'x\n' });
    const old = w.commit('old leak', { 'old.txt': VALUES.host + '\n' });
    git(w.repo, 'update-ref', 'refs/remotes/origin/main', old); // already there (GitHub has it): not what this push adds
    const later = w.commit('later, clean', { 'new.txt': 'fine\n' });
    assert.strictEqual(check(w).status, 0, 'nothing new holds a value');
    const r = check(w, [old + '~1..' + later]);
    assert.strictEqual(r.status, 1, 'an explicit range that includes the old leak finds it');
    assert.strictEqual(check(w, ['origin/main']).status, 0, 'a bare ref means ref..HEAD');
    assert.strictEqual(check(w, ['nonexistent/main']).status, 2, 'a range that cannot be read is an error, not a pass');
  } finally { w.cleanup(); }
});

test('no real-data/ on this computer: the check says so and passes, or fails when GTI_REQUIRE_REAL_DATA=1', () => {
  const w = made();
  try {
    w.commit('leak', { 'a.txt': VALUES.host + '\n' });
    const no = { GTI_REAL_DATA: path.join(w.dir, 'nowhere') };
    const soft = check(w, ['HEAD~0..HEAD'], no);
    assert.strictEqual(soft.status, 0);
    assert.match(soft.stderr, /nothing was checked/);
    const hard = check(w, ['HEAD~0..HEAD'], Object.assign({ GTI_REQUIRE_REAL_DATA: '1' }, no));
    assert.strictEqual(hard.status, 3);
    assert.match(hard.stderr, /nothing could be checked/);
  } finally { w.cleanup(); }
});

test('as a pre-push hook it reads the refs git pushes, checks what each adds and ignores a deletion', () => {
  const w = made();
  try {
    const c1 = w.commit('clean', { 'readme.txt': 'x\n' });
    const c2 = w.commit('leak', { 'a.txt': VALUES.host + '\n' });
    const c3 = w.commit('fix', { 'a.txt': null });
    const ZERO = '0'.repeat(40);
    const hook = (line) => check(w, ['--pre-push', 'origin', 'https://github.com/example/x.git'], { GTI_REQUIRE_REAL_DATA: '1' }, line + '\n');
    let r = hook('refs/heads/main ' + c3 + ' refs/heads/main ' + c1);
    assert.strictEqual(r.status, 1, said(r));
    assert.match(r.stdout, new RegExp('FOUND ' + c2.slice(0, 8) + ' a\\.txt \\[hostDomain\\]'));
    r = hook('refs/heads/main ' + c3 + ' refs/heads/main ' + c2);
    assert.strictEqual(r.status, 0, 'the remote already has the leak: this push adds only the fix\n' + said(r));
    r = hook('refs/heads/main ' + c3 + ' refs/heads/main ' + ZERO); // a new branch: against origin/main, which does not exist here: the whole history
    assert.strictEqual(r.status, 1, said(r));
    r = hook('(delete) ' + ZERO + ' refs/heads/old ' + c1);
    assert.strictEqual(r.status, 0, 'deleting a branch adds nothing');
    noValues(hook('refs/heads/main ' + c3 + ' refs/heads/main ' + c1));
    const line = 'refs/heads/main ' + c3 + ' refs/heads/main ' + c1 + '\n';
    const box = check(w, ['--pre-push', 'gitbox', 'http://192.168.0.1:3000/projects/x.git'], { GTI_REQUIRE_REAL_DATA: '1' }, line);
    assert.strictEqual(box.status, 0, 'a push to the private git box is not the public copy');
    assert.match(box.stderr, /not on GitHub/);
    assert.strictEqual(check(w, ['--pre-push', 'gitbox', 'http://192.168.0.1:3000/projects/x.git'], { GTI_REQUIRE_REAL_DATA: '1', GTI_CHECK_ALL_REMOTES: '1' }, line).status, 1, 'unless every remote is asked for');
  } finally { w.cleanup(); }
});

test('real-data/ is found from a worktree through the main checkout, or through GTI_REAL_DATA, and a wrong GTI_REAL_DATA finds nothing', () => {
  const w = made(), was = process.env.GTI_REAL_DATA;
  delete process.env.GTI_REAL_DATA; // the person running the suite may have it set: this test sets it itself
  try {
    w.commit('clean', { 'readme.txt': 'x\n' });
    const { findRealData } = require('../../scripts/real-values');
    assert.strictEqual(findRealData(w.repo), '', 'a checkout with no real-data/ and none beside it');
    fs.cpSync(w.real, path.join(w.repo, 'real-data'), { recursive: true }); // the main checkout has one (it is gitignored there)
    const wt = path.join(w.dir, 'wt');
    git(w.repo, 'worktree', 'add', '-q', '-b', 'side', wt);
    assert.ok(!fs.existsSync(path.join(wt, 'real-data')), 'the worktree has none of its own');
    assert.strictEqual(fs.realpathSync(findRealData(wt)), fs.realpathSync(path.join(w.repo, 'real-data')), 'found through the main checkout');
    process.env.GTI_REAL_DATA = w.real;
    assert.strictEqual(fs.realpathSync(findRealData(wt)), fs.realpathSync(w.real), 'the environment variable wins');
    process.env.GTI_REAL_DATA = path.join(w.dir, 'wrong');
    assert.strictEqual(findRealData(wt), '', 'a wrong variable is not a quiet fall back');
  } finally { if (was === undefined) delete process.env.GTI_REAL_DATA; else process.env.GTI_REAL_DATA = was; w.cleanup(); }
});
