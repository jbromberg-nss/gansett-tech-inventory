// Loads the real Apps Script files into a node vm context over the fake
// services (the LLL pattern), with the fixtures behind the fake GAdmin, PDQ,
// Meraki and IIQ users. Used by the tests and the preview.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeGas, captured, APP_DIR } = require('./gas-fakes');
const fixtures = require('./fixtures');

// Read once per process: the repo sits on a network share, and every test makes a fresh app.
let sources = null;
function appSources() {
  if (!sources) {
    sources = fs.readdirSync(APP_DIR).filter((f) => f.endsWith('.js')).sort()
      .map((f) => ({ f, src: fs.readFileSync(path.join(APP_DIR, f), 'utf8') }));
  }
  return sources;
}

// The test apps' clock, in one place. The made-up usage data ends in mid-December 2026, so a test on the real clock would change from one
// day to the next (the Audit's idle and unused checks, "last seen" times, the quiet window). Every app starts on this day, at 15:00 UTC (10 am
// in New York), and the clock ticks from there: two changes never share a moment. A test that needs another day says so: makeApp({ today:
// '2027-07-15' }) or app.today('2027-07-15') (it also takes a full time, '2027-07-15T08:30:00Z'); app.ctx.now_ = ... still works for a
// clock of the test's own. The unit suite as a whole is run on three other days to prove none of this leans on the real date:
// app/local/pretend-today.js.
const TEST_DAY = '2026-12-17';
function tickingClock(when) {
  const start = Date.parse(/T/.test(when) ? when : when + 'T15:00:00Z'), began = Date.now();
  if (isNaN(start)) throw new Error('makeApp: "' + when + '" is not a day (YYYY-MM-DD) or a time');
  return () => new Date(start + Date.now() - began);
}

// opts: { as: email, seed: true|false, props: {...}, echo, fixtures: dir (default the sample set), today: 'YYYY-MM-DD' (default TEST_DAY) }
function makeApp(opts) {
  opts = opts || {};
  const gas = makeGas({ active: opts.as, props: opts.props, echo: opts.echo });
  const ctx = vm.createContext(Object.assign({}, gas.globals));
  gas.setContext(ctx);
  for (const { f, src } of appSources()) vm.runInContext(src, ctx, { filename: f });
  const fx = fixtures.load(opts.fixtures);
  ctx.FIXTURES = fx.fakes;
  ctx.now_ = tickingClock(opts.today || TEST_DAY);

  const app = {
    ctx, gas, book: gas.book, captured,
    // The app's clock starts again on this day (or time), and ticks from there.
    today(when) { ctx.now_ = tickingClock(when); return app; },
    // Act as someone for the following calls ('' = nobody signed in).
    as(email) { gas.state.active = email || ''; return app; },
    // Call a page function; returns { value } or { error } (messages kept for the identity scan).
    call(fn, ...args) {
      try {
        const v = ctx[fn](...args);
        return { value: v === undefined ? null : JSON.parse(JSON.stringify(v)) };
      } catch (e) {
        captured.errors.push(String(e && e.message));
        return { error: String(e && e.message) };
      }
    },
    // What Apps Script does before every google.script.run call and every trigger, and node does not: a fresh execution starts again
    // from the code, so every module's globals (Core's school list, Schools and District's per-execution values, Store's memo...)
    // are back to what the files say. This runs the app's files again in the same context and keeps what an execution does not own:
    // the Sheet, the Script Properties, the cache, the triggers, the fake Google data (FAKE_MEMORY_, FAKE_CALLS_) and a clock a test set.
    // Without it a test's second call still sees the first call's schools and settings, and a call that forgets to read them passes.
    newExecution() {
      const keep = { mem: ctx.FAKE_MEMORY_, calls: ctx.FAKE_CALLS_, now: ctx.now_ };
      for (const { f, src } of appSources()) vm.runInContext(src, ctx, { filename: f });
      ctx.FAKE_MEMORY_ = keep.mem; ctx.FAKE_CALLS_ = keep.calls; ctx.now_ = keep.now;
      return app;
    },
    // An edit made in the Sheet itself, the way nobody should: the row of this serial in this tab gets these fields (or, byHand(tab, record), a new
    // row is added), written straight into the fake Sheet with no rule of the app checked. It is the only way a device can have no school
    // or no role (ADR-0005 rule 6): everything the app saves is checked. The app's memo of the tab is dropped so the next read sees it.
    byHand(tab, serial, patch) {
      const sh = gas.book.getSheetByName(tab);
      if (patch === undefined) { sh.rows.push(ctx.Schema.toRow(tab, Object.assign({ updated: '' }, serial))); ctx.Store.forget(); return app; }
      const at = sh.rows.findIndex((r) => ctx.Schema.toObject(tab, r).serial === serial);
      if (at < 0) throw new Error('byHand: no ' + serial + ' in ' + tab);
      sh.rows[at] = ctx.Schema.toRow(tab, Object.assign(ctx.Schema.toObject(tab, sh.rows[at]), patch));
      ctx.Store.forget();
      return app;
    },
    // Devices that may hold a room: an assigned device never does (rule 6), so these become spares with no user, by hand in the Sheet.
    roomy(serials) { serials.forEach((s) => app.byHand('Devices', s, { role: 'spare', person: '' })); return app; },
    // Rows of a tab as objects, via the app's own Schema.
    rows(tab) { return (gas.book.tab(tab) || []).slice(1).map((r) => ctx.Schema.toObject(tab, r)); },
    // Set up the tabs as the tool account, then load the fixture rows.
    seed() {
      const saved = gas.state.active;
      gas.state.active = gas.state.owner;
      ctx.setupSheet();
      gas.state.active = saved;
      const put = (tab, list) => { gas.book.getSheetByName(tab).rows.push(...list.map((o) => ctx.Schema.toRow(tab, o))); };
      put('Techs', fx.rows.techs);
      put('People', fx.rows.people);
      put('Devices', fx.rows.devices);
      return app;
    },
    // The master record's Schools tab, holding these schools (default: the F1 set in fixtures/district.sample.json,
    // with its fake role OUs). Without a call, the tab is empty and the app runs on its sample schools.
    schools(list) {
      ctx.Schools.writeTab(list || require('../../fixtures/district.sample.json').schools);
      return app;
    },
    // The master record's District tab, holding these values (the app keys of a
    // district file), as an admin would have saved them.
    district(values) {
      const keep = {};
      ctx.District.FIELDS.forEach((f) => { if (values[f.key] !== undefined) keep[f.key] = String(values[f.key]); });
      ctx.District.writeTab(Object.assign(ctx.District.sample(), keep));
      ctx.District.forget();
      return app;
    }
  };
  if (opts.seed !== false) app.seed();
  if (opts.heartbeat !== false) ctx.Jobs.installHeartbeat(); // the trigger installTriggers makes: the tests run the jobs the way it would
  if (opts.as) app.as(opts.as);
  return app;
}

// Page-callable functions: top-level functions without a trailing "_".
function publicFunctions(ctx) {
  return Object.keys(ctx).filter((k) => typeof ctx[k] === 'function' && !k.endsWith('_'));
}

// Runs every nightly copy to the end, the way the 2 a.m. trigger and its
// follow-up ticks would, so GAdmin_Copy, PDQ_Copy and People are filled.
function runCopies(app, names) {
  if (names) names.forEach((n) => app.ctx.Copies.start(n)); else app.ctx.Copies.startAll();
  for (let i = 0; i < 60 && app.ctx.Jobs.running().length; i++) {
    const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
    if (!trig) break;
    app.call('jobTick', { triggerUid: trig.getUniqueId() });
  }
  return app;
}

// n school nights: the fakes play one day forward (each device used as it was
// a week earlier), then the nightly GAdmin copy runs, so the Usage tab fills.
function playNights(app, n) {
  for (let i = 0; i < n; i++) {
    app.ctx.FakeControl.playDays(1);
    runCopies(app, ['gadminDevices', 'merakiLoaners']);
  }
  return app;
}

module.exports = { TEST_DAY, makeApp, publicFunctions, fixtures, runCopies, playNights };
