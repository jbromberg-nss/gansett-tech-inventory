// Jobs: chunked timed jobs that save their place (T06: stop well inside the
// 6-minute limit, carry on in the next run).
//
// Credit: the shape is adapted from the job runner in CB_Inventory
// (github.com/NoSubstitute/CB_Inventory, JobManager.gs, MIT licence): job state
// as JSON in Script Properties under a lock, progress and cancel, chained
// 10-second time triggers until done. No code was copied; if any is, its MIT
// notice goes here with it.
//
// A job is a handler that does one chunk and returns the new state:
//   Jobs.handlers.myJob = function (state) { ...; state.cursor = ...; state.done = ...; return state; }
// Keep a chunk to a few seconds, and never hold the script lock around a GAdmin call.
// Still to add when the first real job lands: the 2-hours-a-day budget (T06).

var Jobs = {
  handlers: {},
  BUDGET_MS: 4.5 * 60 * 1000,
  NEXT_RUN_MS: 10 * 1000,
  PREFIX: 'JOB:',

  load: function (name) {
    var raw = PropertiesService.getScriptProperties().getProperty(Jobs.PREFIX + name);
    return raw ? JSON.parse(raw) : null;
  },

  save: function (state) {
    state.updated = now_().toISOString();
    PropertiesService.getScriptProperties().setProperty(Jobs.PREFIX + state.name, JSON.stringify(state));
  },

  running: function () {
    var props = PropertiesService.getScriptProperties().getProperties();
    return Object.keys(props).filter(function (k) { return k.indexOf(Jobs.PREFIX) === 0; })
      .map(function (k) { return JSON.parse(props[k]); })
      .filter(function (s) { return !s.done && !s.cancelled && !s.failed; });
  },

  // Short critical section on the job's saved state (never around a chunk).
  locked: function (fn) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) throw Debug.userError('Busy: try again.');
    try { return fn(); } finally { lock.releaseLock(); }
  },

  // A job's chunk function: registered in handlers, or a nightly copy.
  handler: function (name) {
    if (Jobs.handlers[name]) return Jobs.handlers[name];
    if (String(name).indexOf('copy-') === 0 && typeof Copies !== 'undefined') return Copies.chunk;
    return null;
  },

  start: function (name, params) {
    if (!Jobs.handler(name)) throw Debug.userError('No such job: ' + name + '.');
    var state = Jobs.locked(function () {
      var old = Jobs.load(name);
      if (old && !old.done && !old.cancelled && !old.failed) throw Debug.userError('That job is already running.');
      var s = { name: name, params: params || {}, cursor: null, done: false, cancelled: false, failed: false,
        chunks: 0, started: now_().toISOString() };
      Jobs.save(s);
      return s;
    });
    Jobs.schedule();
    return state;
  },

  cancel: function (name) {
    return Jobs.locked(function () {
      var s = Jobs.load(name);
      if (!s) throw Debug.userError('No such job: ' + name + '.');
      s.cancelled = true;
      Jobs.save(s);
      return s;
    });
  },

  // One trigger run: work through running jobs until the budget is spent,
  // saving each job's place after every chunk.
  tick: function () {
    var t0 = now_().getTime();
    Jobs.running().forEach(function (job) {
      while (now_().getTime() - t0 < Jobs.BUDGET_MS) {
        var s = Jobs.load(job.name);
        if (!s || s.done || s.cancelled || s.failed) break;
        try {
          s = Jobs.handler(s.name)(s);
        } catch (e) {
          s.failed = true;
          s.error = Core.scrub(e && e.message);
          Debug.write('error', 'job ' + s.name, 'chunk failed: ' + s.error);
        }
        s.chunks += 1;
        Jobs.locked(function () {
          var now = Jobs.load(s.name);
          if (now && now.cancelled) s.cancelled = true; // a cancel that came in mid-chunk wins
          Jobs.save(s);
        });
      }
    });
    if (Jobs.running().length) Jobs.schedule(); else Jobs.clearTriggers();
  },

  schedule: function () {
    Jobs.clearTriggers();
    ScriptApp.newTrigger('jobTick').timeBased().after(Jobs.NEXT_RUN_MS).create();
  },

  clearTriggers: function () {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === 'jobTick') ScriptApp.deleteTrigger(t);
    });
  }
};
