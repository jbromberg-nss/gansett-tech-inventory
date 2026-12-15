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

// opts: { as: email, seed: true|false, props: {...}, echo, fixtures: dir (default the sample set) }
function makeApp(opts) {
  opts = opts || {};
  const gas = makeGas({ active: opts.as, props: opts.props, echo: opts.echo });
  const ctx = vm.createContext(Object.assign({}, gas.globals));
  gas.setContext(ctx);
  for (const { f, src } of appSources()) vm.runInContext(src, ctx, { filename: f });
  const fx = fixtures.load(opts.fixtures);
  ctx.FIXTURES = fx.fakes;

  const app = {
    ctx, gas, book: gas.book, captured,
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
    // A District settings sheet next to the master record, holding these values
    // (the app keys of a district file), as an admin would have made it.
    district(values) {
      const keep = {};
      ctx.District.FIELDS.forEach((f) => { if (values[f.key] !== undefined) keep[f.key] = String(values[f.key]); });
      ctx.District.writeSheet(Object.assign(ctx.District.sample(), keep));
      ctx.District.forget();
      return app;
    }
  };
  if (opts.seed !== false) app.seed();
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

module.exports = { makeApp, publicFunctions, fixtures, runCopies, playNights };
