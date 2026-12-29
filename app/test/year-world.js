// Shared set-up for the tests that play a school year on the F1 fakes with a test clock (not a test itself: no .test.js in its name).
// world() gives an app whose clock the test moves (at), with the nightly run (nightly), page calls in a fresh execution (fresh), the summer
// steps run part by part as the page does (run), Google Admin edited by hand (user, moveOu), IIQ's own rollover (iiqRollover) and the Audit
// counted by kind (count). Made-up people only.
'use strict';
const path = require('path');
const fs = require('fs');
const { makeApp } = require('../local/app');
const ROOT = path.join(__dirname, '..', '..');

const ADMIN = 'sdomenicali@nssk12.org', TECH = 'astella@nssk12.org';

// New York's offset from UTC in minutes at an instant (-300 in winter, -240 in summer), whatever zone the machine is in.
function nyOffsetMinutes(ms) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'longOffset' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName').value;
  const m = /GMT([+-])(\d\d):(\d\d)/.exec(part);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

function world(opts) {
  opts = opts || {};
  const app = makeApp({ as: ADMIN, seed: opts.seed }).schools();
  let clock = Date.parse(opts.start || '2026-12-09T15:00:00Z');
  app.ctx.now_ = () => new Date(clock += 5);
  // hour is New York wall time (EST: UTC-5, EDT: UTC-4)
  app.at = (day, hour) => {
    hour = hour === undefined ? 10 : hour;
    const guess = new Date(day + 'T' + String(Math.floor(hour)).padStart(2, '0') + ':' + String(Math.round((hour % 1) * 60)).padStart(2, '0') + ':00Z').getTime();
    clock = guess - nyOffsetMinutes(guess) * 60000;
    return app;
  };
  app.clock = () => new Date(clock);
  const mem = () => { app.ctx.Services.gadmin(); app.ctx.FakeControl.today(); return app.ctx.FAKE_MEMORY_; };
  app.mem = mem;
  app.coll = (c) => ({
    all: () => mem()[c].order.map((k) => JSON.parse(mem()[c].json[k])),
    get: (k) => (k in mem()[c].json ? JSON.parse(mem()[c].json[k]) : null),
    put: (k, rec) => { const m = mem()[c]; if (!(k in m.json)) m.order.push(k); m.json[k] = JSON.stringify(rec); },
    del: (k) => { const m = mem()[c]; delete m.json[k]; m.order = m.order.filter((x) => x !== k); }
  });
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gdev = (s) => app.coll('gadminDevices').get(s);
  app.person = (e) => app.rows('People').find((d) => d.email === e);
  app.fresh = (fn, ...a) => { app.newExecution(); return app.call(fn, ...a); }; // one page call = one execution
  app.ticks = (max) => {
    for (let i = 0; i < (max || 200) && app.ctx.Jobs.running().length; i++) {
      const t = app.gas.state.triggers.find((x) => x.getHandlerFunction() === 'jobTick');
      if (!t) break;
      app.newExecution();
      app.call('jobTick', { triggerUid: t.getUniqueId() });
      clock += 11000;
    }
    return app;
  };
  app.nightly = (day) => { // the 2 a.m. run and its ticks; the fakes' "today" follows the clock
    app.at(day, 2);
    app.coll('control').put('today', day);
    if (!app.gas.state.triggers.some((t) => t.getHandlerFunction() === 'nightly')) {
      const who = app.gas.state.active; app.as(app.gas.state.owner); app.call('installTriggers'); app.as(who);
    }
    const t = app.gas.state.triggers.find((x) => x.getHandlerFunction() === 'nightly');
    app.newExecution();
    const r = app.call('nightly', { triggerUid: t.getUniqueId() });
    if (r.error) app.nightlyError = r.error;
    return app.ticks();
  };
  app.copy = (names) => { names.forEach((n) => { app.newExecution(); app.ctx.Copies.start(n); }); return app.ticks(); };
  app.status = (n) => { app.newExecution(); return JSON.parse(JSON.stringify(app.ctx.Copies.status(n))); };
  app.audit = (school) => { app.newExecution(); const r = app.call('auditList', school || ''); if (r.error) throw new Error(r.error); return r.value; };
  app.count = (a) => { const o = {}; (a || app.audit()).findings.filter((f) => !f.hidden).forEach((f) => { o[f.check] = (o[f.check] || 0) + 1; }); return o; };
  app.run = (step, school) => { // a summer write step to its end, part by part, as the page does
    const out = [];
    app.newExecution();
    const st = app.call('summerState', school).value.steps.find((s) => s.id === step);
    const parts = st.parts;
    for (let i = 1; i <= parts; i++) {
      app.newExecution();
      const r = app.call('runSummerWrite', step, { school, part: i, of: parts });
      out.push(r.error ? { error: r.error } : { ok: r.value.ok, done: r.value.done, left: r.value.left, txId: r.value.txId, message: r.value.message });
      app.ticks();
    }
    return out;
  };
  app.steps = (school) => { app.newExecution(); const v = app.call('summerState', school); if (v.error) return v.error; return v.value.steps.map((s) => s.id + ':' + (s.ok ? 'ok' : s.unclear ? 'unclear' : 'open(' + s.rows.length + ')')).join(' '); };
  // Google Admin and IIQ, by hand
  app.addOu = (p) => { const parts = p.split('/'); app.coll('gadminOrgUnits').put('id:x' + p, { name: parts.pop(), orgUnitPath: p, orgUnitId: 'id:x' + p, parentOrgUnitPath: parts.join('/') }); };
  app.delOu = (p) => { const c = app.coll('gadminOrgUnits'); c.all().filter((o) => o.orgUnitPath === p).forEach((o) => c.del(o.orgUnitId)); };
  app.moveOu = (from, to) => { // rename or move a class-year OU: everyone and everything in it goes along, as Google does
    const c = app.coll('gadminOrgUnits');
    c.all().filter((o) => o.orgUnitPath === from).forEach((o) => { o.orgUnitPath = to; o.parentOrgUnitPath = to.split('/').slice(0, -1).join('/'); c.put(o.orgUnitId, o); });
    ['gadminUsers', 'gadminDevices'].forEach((k) => { const x = app.coll(k); x.all().filter((r) => r.orgUnitPath === from).forEach((r) => { r.orgUnitPath = to; x.put(k === 'gadminUsers' ? r.primaryEmail : r.serialNumber, r); }); });
  };
  app.user = (email, change) => { const c = app.coll('gadminUsers'), u = c.get(email); change(u); c.put(email, u); };
  app.iiq = (email, change) => { const c = app.coll('iiqUsers'), k = c.all().find((u) => String(u.Email).toLowerCase() === email); if (!k) return false; change(k); c.put(k.Email, k); return true; };
  app.classYear = (e) => app.ctx.Core.classYearFromEmail(e);
  // IIQ moves everyone up a grade and to the school that grade is at (its own summer rollover)
  app.iiqRollover = () => {
    const at = (g) => (g <= 4 ? 'Elementary school' : g <= 8 ? 'Middle school' : 'High school');
    const c = app.coll('iiqUsers');
    let n = 0;
    c.all().forEach((u) => {
      if (!/student/i.test(u.RoleName || '')) return;
      const g = u.Grade === 'K' ? 0 : Number(u.Grade);
      if (!Number.isInteger(g) || u.Grade === '') return;
      if (g >= 12) { u.IsActive = false; c.put(u.Email, u); return; }
      u.Grade = String(g + 1); u.LocationName = at(g + 1); c.put(u.Email, u); n++;
    });
    return n;
  };
  return app;
}

module.exports = { ROOT, world, ADMIN, TECH, fs, path };
