// Jobs: chunked timed jobs that save their place (T06: stop well inside the
// 6-minute limit, carry on in the next run).
//
// Credit: the shape is adapted from the job runner in CB_Inventory
// (github.com/NoSubstitute/CB_Inventory, JobManager.gs, MIT licence): job state
// as JSON in Script Properties under a lock, progress and cancel. No code was copied; if any is, its MIT
// notice goes here with it.
//
// A job is a handler that does one chunk and returns the new state:
//   Jobs.handlers.myJob = function (state) { ...; state.cursor = ...; state.done = ...; return state; }
// Keep a chunk to a few seconds, and never hold the script lock around a GAdmin call.
//
// What runs the jobs: ONE permanent trigger, the heartbeat (installTriggers makes it; Management -> Status says when it is missing):
// the function jobTick, every HEARTBEAT_MINUTES. Starting a job only saves its state; the next heartbeat finds it and works through the
// running jobs until its budget is spent, then ends. There is no chain of one-time triggers to break (a trigger that fails to be made,
// a run that meets a busy lock, a job started as the last run ends all used to leave a job with nothing to run it: round 3 review M2).
// Still to add when the first real job lands: the 2-hours-a-day budget (T06).

var Jobs = {
  handlers: {},
  // The heartbeat: how often jobTick runs (Apps Script allows 1, 5, 10, 15 or 30). A job waits at most this long to start, and again
  // for the next run when a run has used its budget: a minute, because an admin who approved and a technician who refreshed the user list are
  // waiting for it. 1,440 runs a day; one with no job to run ends at once (tick), at a second or two each well inside Google's 6 hours a day.
  HEARTBEAT_MINUTES: 1,
  HEARTBEAT_HANDLER: 'jobTick',
  // A run does work for this long at most, and starts no chunk once CHUNK_MARGIN_MS of it is left, so it ends before the next
  // heartbeat (a chunk that reads IIQ or Google Admin page after page can take over a minute; Google kills a run at 6 minutes).
  BUDGET_MS: 4.5 * 60 * 1000,
  CHUNK_MARGIN_MS: 90 * 1000,
  // A job nothing has saved for this long was killed mid-chunk: it is not running any more. A job is saved after every chunk and a
  // run follows every heartbeat, so 10 minutes of silence is not a job waiting its turn (a run killed at 6 minutes, its last save up
  // to 3 minutes before, is followed by the next heartbeat within a minute of its claim lapsing).
  DEAD_MS: 10 * 60 * 1000,
  PREFIX: 'JOB:',
  // A run is killed at 6 minutes, so a tick that claimed the right to run holds it for that long at most: a heartbeat that fires while
  // the run before it is still working finds the claim and does nothing.
  TICK_MAX_MS: 6 * 60 * 1000,
  RUNNING_KEY: 'JOB_TICK_RUNNING_UNTIL',

  load: function (name) {
    var raw = Settings.get(Jobs.PREFIX + name);
    return raw ? JSON.parse(raw) : null;
  },

  save: function (state) {
    state.updated = now_().toISOString();
    Settings.set(Jobs.PREFIX + state.name, JSON.stringify(state));
  },

  // Whether a saved job is still going: not finished, cancelled or failed, and saved within the last DEAD_MS.
  live: function (s) {
    if (!s || s.done || s.cancelled || s.failed) return false;
    var saved = Date.parse(s.updated || s.started || '');
    return !(saved && now_().getTime() - saved > Jobs.DEAD_MS);
  },

  running: function () {
    var props = Settings.withPrefix(Jobs.PREFIX);
    return Object.keys(props).map(function (k) { return JSON.parse(props[k]); })
      .filter(Jobs.live);
  },

  // Short critical section on the job's saved state (never around a chunk).
  locked: function (fn) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) throw Debug.userError('Busy: try again.');
    Settings.reload(); // what is read inside the lock is read after it was won
    try { return fn(); } finally { lock.releaseLock(); }
  },

  // A job's chunk function: registered in handlers, or a nightly copy.
  handler: function (name) {
    if (Jobs.handlers[name]) return Jobs.handlers[name];
    if (String(name).indexOf('copy-') === 0 && typeof Copies !== 'undefined') return Copies.chunk;
    if (name === 'gadmin-drain' && typeof GAdminQueue !== 'undefined') return GAdminQueue.chunk; // the Waiting queue's drain (T75)
    if (name === 'log-index' && typeof LogIndex !== 'undefined') return LogIndex.chunk; // the Log's two summaries, built a chunk at a time (LogIndex.js)
    return null;
  },

  start: function (name, params) {
    if (!Jobs.handler(name)) throw Debug.userError('No such job.'); // never the name: the page sent it, and a thrown error goes to the execution log
    return Jobs.locked(function () {
      var old = Jobs.load(name);
      if (Jobs.live(old)) { var busy = Debug.userError('That job is already running.'); busy.alreadyRunning = true; throw busy; }
      var s = { name: name, params: params || {}, cursor: null, done: false, cancelled: false, failed: false,
        chunks: 0, started: now_().toISOString() };
      Jobs.save(s);
      return s; // the next heartbeat runs it
    });
  },

  cancel: function (name) {
    return Jobs.locked(function () {
      var s = Jobs.load(name);
      if (!s) throw Debug.userError('No such job.');
      s.cancelled = true;
      Jobs.save(s);
      return s;
    });
  },

  // Is a tick running now (it claimed the run and has not let go or run past TICK_MAX_MS)?
  tickRunning_: function () {
    var until = Date.parse(Settings.get(Jobs.RUNNING_KEY));
    return !!until && until > now_().getTime();
  },

  // The tick takes the claim, or finds another tick holding it (then it does nothing: that tick is working). A lock that stays busy for
  // 10 seconds is the same answer: nothing was started, and the next heartbeat tries again.
  claimTick_: function () {
    try {
      return Jobs.locked(function () {
        if (Jobs.tickRunning_()) return false;
        Settings.set(Jobs.RUNNING_KEY, new Date(now_().getTime() + Jobs.TICK_MAX_MS).toISOString());
        return true;
      });
    } catch (e) {
      if (e && e.name === 'UserError') return false;
      throw e;
    }
  },

  releaseTick_: function () {
    try { Jobs.locked(function () { Settings.set(Jobs.RUNNING_KEY, ''); }); } catch (e) { /* the claim lapses by itself at TICK_MAX_MS */ }
  },

  // One heartbeat run: work through running jobs until the budget is spent, saving each job's place after every chunk.
  tick: function () {
    Jobs.sweep_();
    if (!Jobs.running().length) return; // most heartbeats: nothing to do, so nothing else is read or written
    Jobs.noteBuild_();
    if (!Jobs.claimTick_()) return;
    try {
      Jobs.work_();
    } finally {
      Jobs.releaseTick_();
    }
  },

  // A saved write of the Waiting queue that nobody is working on (its execution was killed, a lock stayed busy) gets the drain job started here.
  // Never throws: the heartbeat must go on to the jobs it has.
  sweep_: function () {
    try { if (typeof GAdminQueue !== 'undefined') GAdminQueue.sweep(); } catch (e) { /* the sweep is a safety net only */ }
  },

  // The id of the code a timed run is running (Build.id, the hash of the page's text), kept for Management -> Status, which compares it
  // with the page's own: after a rollback or between a push and a redeploy the page and the timed jobs can be different versions.
  BUILD_KEY: 'JOBS_BUILD',
  noteBuild_: function () {
    try {
      var id = Build.id();
      if (id && Settings.get(Jobs.BUILD_KEY) !== id) Settings.set(Jobs.BUILD_KEY, id);
    } catch (e) { /* only a note for the Status page */ }
  },

  // For Status: the page's build and the build the timed runs last saw. mixed: both are known and they differ.
  buildStatus: function () {
    var page = Build.id(), jobs = Settings.get(Jobs.BUILD_KEY);
    return { page: page, jobs: jobs, mixed: !!page && !!jobs && page !== jobs };
  },

  work_: function () {
    var t0 = now_().getTime();
    Settings.reload();
    Jobs.running().forEach(function (job) {
      while (now_().getTime() - t0 < Jobs.BUDGET_MS - Jobs.CHUNK_MARGIN_MS) {
        Settings.reload(); // another execution may have cancelled the job, or saved it, since the last chunk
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
        // A chunk that has to wait for something (the drain meets another drain's claim) sets `pause`: this run leaves the job alone
        // and the next heartbeat tries again. Without it the loop would spin on the same chunk until the budget ran out.
        var pause = s.pause;
        delete s.pause;
        Jobs.locked(function () {
          var now = Jobs.load(s.name);
          if (now && now.cancelled) s.cancelled = true; // a cancel that came in mid-chunk wins
          Jobs.save(s);
        });
        if (pause) break;
      }
    });
  },

  // The heartbeat trigger(s) of this project.
  heartbeats_: function () {
    return ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === Jobs.HEARTBEAT_HANDLER; });
  },

  // Makes the one permanent trigger (replacing any jobTick trigger, which includes the one-time ones an older version left behind).
  // installTriggers and setupTestCopy call it.
  installHeartbeat: function () {
    Jobs.heartbeats_().forEach(function (t) { ScriptApp.deleteTrigger(t); });
    ScriptApp.newTrigger(Jobs.HEARTBEAT_HANDLER).timeBased().everyMinutes(Jobs.HEARTBEAT_MINUTES).create();
  },

  // For Management -> Status: whether the heartbeat exists (no jobs run without it) and how often it fires. A project whose
  // triggers cannot be listed reports nothing wrong rather than a false alarm.
  heartbeatStatus: function () {
    var n = 0;
    try { n = Jobs.heartbeats_().length; } catch (e) { return { installed: true, minutes: Jobs.HEARTBEAT_MINUTES, unknown: true }; }
    return { installed: n > 0, minutes: Jobs.HEARTBEAT_MINUTES };
  }
};
