// Set-up shared by the tests of the Google Admin write path (not a test: run.js runs only *.test.js). F1 fixtures only.
'use strict';

const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const TECH = 'astella@nssk12.org';      // NPS technician (F1)
const ADMIN = 'sdomenicali@nssk12.org'; // admin (F1)

// A fresh app with every nightly copy run and a clock the test moves. Every page call and every trigger starts as a new execution.
function fresh(district) {
  const app = makeApp({ as: ADMIN }).schools();
  runCopies(app);
  if (district) app.district(district);
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; return app; };
  const raw = app.call;
  app.starts = []; // functions run at the start of every execution (a hook on the code does not outlive its execution)
  app.call = (fn, ...args) => { app.newExecution(); app.starts.forEach((f) => f(app)); return raw(fn, ...args); };
  app.ok = (fn, ...args) => { const r = app.call(fn, ...args); if (r.error || !r.value || r.value.ok === false) throw new Error(fn + ' did not work: ' + JSON.stringify(r).slice(0, 400)); return r.value; };
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.g = () => app.ctx.Services.gadmin();
  app.google = (s) => Object.assign({ annotatedUser: '', annotatedLocation: '', annotatedAssetId: '', notes: '' }, app.ctx.Services.gadmin().getDevice(s));
  app.text = (s) => app.ctx.Plan.deviceNotesPart(app.google(s).notes); // the device notes part of Google Admin's notes, without the history
  app.waiting = (s) => app.rows('Waiting').filter((w) => !s || w.serial === s);
  app.log = (s) => app.rows('Log').filter((l) => l.serial === s);
  app.night = () => { app.tick(12 * 3600e3); runCopies(app, ['gadminDevices']); return app; };
  app.findings = (s) => app.call('auditList', '').value.findings.filter((f) => f.serial === s || (f.devices || []).includes(s));
  app.drain = () => drainQueue(app);
  app.fail = (method, status, times) => app.ctx.FakeControl.fail({ system: 'gadmin', method, status, times: times || 1 });
  return app;
}

// NPS student devices, active in Google Admin and in the nightly copy.
function assigned(app, n) {
  const inCopy = {};
  app.rows('GAdmin_Copy').forEach((c) => { inCopy[c.serial] = c; });
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && inCopy[d.serial] && inCopy[d.serial].status === 'ACTIVE').slice(0, n || 1);
}

// NPS spares (no user, no number), active in Google Admin and in the nightly copy: the devices that hold a room.
function spares(app, n) {
  const inCopy = {};
  app.rows('GAdmin_Copy').forEach((c) => { inCopy[c.serial] = c; });
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.number && inCopy[d.serial] && inCopy[d.serial].status === 'ACTIVE').slice(0, n || 1);
}

// Google Admin refuses every write to these serials, always (403, one device at a time); reads and every other device work.
function refuse(app, serials, status) {
  const bad = new Set(serials);
  const code = status || 403;
  app.starts.push((a) => {
    const g = a.ctx.Services.gadmin(), many = g.patchDevices, one = g.patchDevice;
    const no = () => a.ctx.Services.error('GAdmin', code, code === 403 ? 'forbidden' : 'invalid', 'Not Authorized to access this resource/api');
    const w = Object.assign({}, g, {
      patchDevice: (s, f, id) => { if (bad.has(s)) throw no(); return one(s, f, id); },
      patchDevices: (items) => { const good = items.filter((it) => !bad.has(it.serial)); good.stillWanted = items.stillWanted; const out = many(good); return items.map((it) => (bad.has(it.serial) ? { serial: it.serial, result: 'refused', status: code, reason: code === 403 ? 'forbidden' : 'invalid' } : out[good.indexOf(it)])); }
    });
    a.ctx.Services.gadmin = () => w;
  });
}
const show = (list) => JSON.stringify(list.map((f) => f.check + ': ' + f.text));

module.exports = { fresh, assigned, spares, refuse, show, makeApp, runCopies, drainQueue, TECH, ADMIN };
