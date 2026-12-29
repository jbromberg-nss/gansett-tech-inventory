// The local preview (app/preview/server.js) serves fake data, and ?as=<email> signs anyone in as anyone, so by default it listens on
// 127.0.0.1 only, and ?as= is honoured only for a request from this computer, also when --host opens the server to the network
// (review 2, m5). Starts the real server on a free port; F1 data only.
'use strict';

const assert = require('assert');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const SERVER = path.join(__dirname, '..', 'preview', 'server.js');

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
// Non-loopback IPv4 addresses of this computer (a request to one comes from that address, not from 127.0.0.1).
const lanAddresses = () => [].concat(...Object.values(os.networkInterfaces())).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);

function start(args, ready) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER, '--sample', '--as', TECH].concat(args), { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('the preview did not start: ' + out.slice(0, 300))); }, 60000);
    child.stdout.on('data', (d) => { out += d; if ((ready || /Preview on/).test(out)) { clearTimeout(timer); resolve({ child, out: () => out }); } });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('the preview exited (' + code + '): ' + out.slice(0, 300))); });
  });
}
const get = (host, port, p) => new Promise((resolve, reject) => {
  http.get({ host, port, path: p }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve(b)); }).on('error', reject);
});
const signedInAs = (html) => JSON.parse(html.match(/var BOOT = (.*?);<\/script>/)[1]).tech.email;
const refused = (host, port) => new Promise((resolve) => { const s = net.connect(port, host); s.on('connect', () => { s.destroy(); resolve(false); }); s.on('error', (e) => resolve(e.code === 'ECONNREFUSED')); });

test('by default the preview listens on 127.0.0.1 only, and ?as= signs this computer\'s browser in', async () => {
  const port = await freePort();
  const srv = await start(['--port', String(port)]);
  try {
    assert.strictEqual(signedInAs(await get('127.0.0.1', port, '/')), TECH);
    for (const lan of lanAddresses()) assert.ok(await refused(lan, port), 'the preview answers on ' + lan.replace(/\d+$/, '*'));
    assert.strictEqual(signedInAs(await get('127.0.0.1', port, '/?as=' + ADMIN)), ADMIN, '?as= works from this computer');
  } finally { srv.child.kill(); }
});

test('with --host the server is open to the network, and ?as= from another computer is ignored', async () => {
  const lan = lanAddresses()[0];
  if (!lan) { console.log('     (no network address on this computer: the second half is not run)'); return; }
  const port = await freePort();
  const srv = await start(['--port', String(port), '--host', '0.0.0.0'], /Listening on/);
  try {
    assert.match(srv.out(), /Listening on 0\.0\.0\.0, so other computers can open it/);
    assert.strictEqual(signedInAs(await get(lan, port, '/')), TECH, 'reachable from the network address');
    assert.strictEqual(signedInAs(await get(lan, port, '/?as=' + ADMIN)), TECH, '?as= from a network address does not sign anyone in as someone else');
    assert.strictEqual(signedInAs(await get('127.0.0.1', port, '/?as=' + ADMIN)), ADMIN, 'but it still does from this computer');
  } finally { srv.child.kill(); }
});

test('--showcase (the README screenshots, which are public) refuses district values that differ from the sample, and takes the sample\'s values', async () => {
  const fs = require('fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gti-showcase-'));
  try {
    const sample = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'fixtures', 'district.sample.json'), 'utf8'));
    const bad = path.join(dir, 'district.json');
    fs.writeFileSync(bad, JSON.stringify(Object.assign({}, sample, { hostDomain: 'ad.invented-district.example' })));
    const r = require('child_process').spawnSync(process.execPath, [SERVER, '--showcase', '--fixtures', path.join(__dirname, '..', '..', 'fixtures'), '--district', bad, '--port', String(await freePort())], { encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /--showcase is for screenshots, which are public.*differs from the sample in: hostDomain/);
    assert.ok(r.stderr.indexOf('invented-district') < 0, 'the value is not printed');
    const ok = path.join(dir, 'example.json');
    fs.writeFileSync(ok, JSON.stringify(sample));
    const port = await freePort();
    const child = spawn(process.execPath, [SERVER, '--showcase', '--fixtures', path.join(__dirname, '..', '..', 'fixtures'), '--district', ok, '--as', 'sdomenicali@nssk12.org', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      await new Promise((resolve, reject) => { let o = ''; const t = setTimeout(() => reject(new Error('no start: ' + o)), 60000); child.stdout.on('data', (d) => { o += d; if (/Preview on/.test(o)) { clearTimeout(t); resolve(); } }); child.stderr.on('data', (d) => { o += d; }); child.on('exit', () => { clearTimeout(t); reject(new Error('exited: ' + o)); }); });
    } finally { child.kill(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
