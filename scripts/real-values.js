'use strict';
// The district's real values, as patterns, for the guards that keep them out of the repository (app/test/district.test.js and
// scripts/check-history.js). Node only, no dependencies.
//
// real-data/ is gitignored, so a git worktree has none of its own: it is looked for in $GTI_REAL_DATA (only there, when set), else in the
// checkout's own real-data/, then in the main checkout's (git rev-parse --git-common-dir). A pattern is never printed: callers report the
// kind of value ("OU", "adNetbios", "never-public line 3") and where it was found, nothing else.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const escape = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @return {string} the real-data folder (one that holds district.json), or '' when this computer has none. */
function findRealData(root) {
  const candidates = [];
  // When GTI_REAL_DATA is set it is the only place looked at: a wrong path is "not found", never a quiet fall back to another folder.
  if (process.env.GTI_REAL_DATA) return fs.existsSync(path.join(process.env.GTI_REAL_DATA, 'district.json')) ? path.resolve(process.env.GTI_REAL_DATA) : '';
  candidates.push(path.join(root, 'real-data'));
  try {
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (common) candidates.push(path.join(path.dirname(path.resolve(root, common)), 'real-data'));
  } catch (e) { /* not a git checkout */ }
  return candidates.find((d) => fs.existsSync(path.join(d, 'district.json'))) || '';
}

/**
 * The values from real-data/ that must never appear in anything git publishes: district values that differ from the sample, OU names
 * that are not in the sample OUs, and every pattern in real-data/never-public.txt (a line, or `re:<regex>`).
 * @param {string} realDir the folder findRealData found
 * @param {string} root the checkout whose fixtures hold the sample values
 * @return {{kind: string, re: RegExp}[]}
 */
function needles(realDir, root) {
  const real = JSON.parse(fs.readFileSync(path.join(realDir, 'district.json'), 'utf8'));
  const sample = JSON.parse(fs.readFileSync(path.join(root, 'fixtures', 'district.sample.json'), 'utf8'));
  const sampleOus = new Set(fs.readFileSync(path.join(root, 'fixtures', 'gadmin-orgunits.json'), 'utf8').match(/"orgUnitPath":"\/[^"]*"/g).map((s) => s.slice(16, -1)));
  const out = [];
  // A top-level OU name is often a plain phrase (Google Admin), so it counts only as a path: "/Name" or /Name/.
  const add = (kind, v) => out.push({ kind, re: new RegExp(v.includes('/') || v.includes('=') || v.includes('.') || v.endsWith('\\') ? escape(v) : '/' + escape(v) + '["/]') });
  ['hostDomain', 'adBase', 'ssidStaff', 'ssidStudent'].forEach((k) => { if (real[k] && real[k] !== sample[k]) add(k, real[k]); });
  if (real.adNetbios && real.adNetbios !== sample.adNetbios) add('adNetbios', real.adNetbios + '\\'); // DOMAIN\user, also as JSON writes it (DOMAIN\\user)
  [...Object.values(real.ouRename || {}), ...(real.extraOUs || [])].forEach((p) => {
    const leaf = p.split('/').pop();
    if (!sampleOus.has(p) && ![...sampleOus].some((q) => q.split('/').pop() === leaf)) add('OU', p.includes('/') ? p : leaf);
  });
  const list = path.join(realDir, 'never-public.txt');
  if (fs.existsSync(list)) {
    fs.readFileSync(list, 'utf8').split(/\r?\n/).forEach((raw, i) => {
      const l = raw.trim();
      if (!l || l.startsWith('#')) return;
      out.push({ kind: 'never-public line ' + (i + 1), re: l.startsWith('re:') ? new RegExp(l.slice(3)) : new RegExp(escape(l)) });
    });
  }
  return out;
}

/** @return {string[]} the kinds of the needles this text holds (one entry per needle), never the values */
function kindsIn(text, list) {
  return list.filter((n) => n.re.test(text)).map((n) => n.kind);
}

// Files whose bytes this scan cannot read as text: a picture is checked by the way it is made (app/README.md), not here.
const BINARY = /\.(png|jpe?g|gif|ico|pdf|zip|bundle)$/i;

module.exports = { findRealData, needles, kindsIn, BINARY };
