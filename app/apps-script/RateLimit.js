// RateLimit: a ceiling on what one technician can save or ask another system for in an hour (review 2, security m3).
//
// A stuck page, a loop pasted into the browser console or a careless script can fill the Log (a Sheet stops at 20 million cells, about
// 1.8 million Log rows if nothing else were in it, and then every change fails), burn the day's UrlFetch quota on Google Admin patches, or queue thousands of Waiting
// rows. This is a fuse, not a quota: both limits are above a real day (the first day of school: one technician assigns 300
// devices one at a time. A hand-out through the page counts about five calls (savePrefs when a preference changed, network, dialogFacts
// twice, assignDevice; askFirst is free), so about 1,500 calls and 2,300 Log rows, and the bulk fixes on top stay under 2,000), and 400 hand-outs in one
// clock hour would reach it; a runaway is refused within minutes (a loop of markSeen with 300 serials a call reaches the Log row limit in 67 calls).
//
// How it counts (CacheService, one number for each technician, kind and clock hour in the school's time zone):
//   writes     page calls of a technician, except the reads named in FREE below: one each, counted when the call starts
//   Log rows   what those calls append to the Log (Store.commit tells noteWritten_), added when the call ends
// A counted call is refused when the technician is already at a limit; one call may take the count past it (it is checked at the start).
//
// What is never limited: the reads named in FREE (search, device page, Audit list, Log list, asking first), admin-only functions (Management, Bulk, Import,
// Rollover, Archive: an admin already holds bulk powers, so a limit would only get in the way), timed jobs and the Google Admin drain
// (they run as a trigger or an admin call, never through enter).
// The count is soft: CacheService is not atomic, so two calls at the same moment may count once, and a cache that fails lets every
// call through. The tab is not written for a refusal except once for each technician and hour (a Debug_Log line with no name in it).
//
// The limits are the constants below and nowhere else.

var RateLimit = {
  WRITES_PER_HOUR: 2000,      // calls that save a change or ask another system, one technician, one clock hour
  LOG_ROWS_PER_HOUR: 20000,   // Log rows those calls add, one technician, one clock hour
  KEEP_SECONDS: 7200,         // how long a count stays in the cache (a clock hour plus slack; a new hour is a new key anyway)

  // The tech-level page calls that do NOT count: reads of the record that spend no other system's quota. Every other tech-level call counts, so
  // a page function added later is limited until someone says it is a read (a forgotten name is counted, never free).
  FREE: {
    serverBuild: 1, lookup: 1, searchList: 1, devicePage: 1, personPage: 1, askFirst: 1, previewBatchFix: 1, auditList: 1, auditEvidence: 1,
    usersStatus: 1, logList: 1, undoPreview: 1, modelList: 1, lookupHash: 1, problemReport: 1, calendarState: 1, previewCalendar: 1,
    googleAdminProgress: 1, roomLists: 1
  },

  /** @param {string} where a page function's name @return {boolean} whether a technician's call to it counts toward the hourly limit */
  counts: function (where) { return !Object.prototype.hasOwnProperty.call(RateLimit.FREE, where); },

  state_: null, // this execution's counting, set by enter and ended by finish; null for a call that is not counted

  // Called by serveOne_ for a tech-level call once the gate has passed. Throws a UserError when the technician is at a limit.
  enter: function (where, tech) {
    RateLimit.state_ = null;
    if (!RateLimit.counts(where)) return;
    var over = null;
    try {
      var cache = CacheService.getScriptCache();
      var hour = RateLimit.hour_();
      var who = Debug.token(tech.email);
      var writesKey = 'rl:w:' + who + ':' + hour, rowsKey = 'rl:r:' + who + ':' + hour;
      var writes = Number(cache.get(writesKey)) || 0, rows = Number(cache.get(rowsKey)) || 0;
      if (writes >= RateLimit.WRITES_PER_HOUR) over = { what: 'calls', writes: writes, rows: rows };
      else if (rows >= RateLimit.LOG_ROWS_PER_HOUR) over = { what: 'rows', writes: writes, rows: rows };
      if (over) {
        var hitKey = 'rl:h:' + who + ':' + hour;
        if (!cache.get(hitKey)) {
          cache.put(hitKey, '1', RateLimit.KEEP_SECONDS);
          Debug.write('warn', where, 'a technician reached the hourly limit on ' + (over.what === 'calls' ? 'saves and lookups' : 'Log rows') +
            ' (saves and lookups ' + RateLimit.n_(writes) + ' of ' + RateLimit.n_(RateLimit.WRITES_PER_HOUR) + ', Log rows ' + RateLimit.n_(rows) + ' of ' +
            RateLimit.n_(RateLimit.LOG_ROWS_PER_HOUR) + '); the saves of that technician are refused until the next hour');
        }
      } else {
        cache.put(writesKey, String(writes + 1), RateLimit.KEEP_SECONDS);
        RateLimit.state_ = { cache: cache, rowsKey: rowsKey, rows: 0 };
      }
    } catch (e) {
      RateLimit.state_ = null; // a cache that fails must not stop the work
      over = null;
    }
    if (over) throw Debug.userError(RateLimit.message_(over.what));
  },

  // The Log rows a commit added, for the call being counted (Store.commit).
  noteWritten_: function (change) {
    if (!RateLimit.state_) return;
    var n = 0;
    (change.appends || []).forEach(function (a) { if (a.tab === 'Log') n++; });
    RateLimit.state_.rows += n;
  },

  // The end of a counted call: its Log rows join the technician's count for the hour.
  finish: function () {
    var s = RateLimit.state_;
    RateLimit.state_ = null;
    if (!s || !s.rows) return;
    try {
      s.cache.put(s.rowsKey, String((Number(s.cache.get(s.rowsKey)) || 0) + s.rows), RateLimit.KEEP_SECONDS);
    } catch (e) { /* a cache that fails lets the work through */ }
  },

  // The clock hour in the school's time zone, as a key part.
  hour_: function () { return Utilities.formatDate(now_(), Session.getScriptTimeZone(), 'yyyyMMddHH'); },

  // 20000 -> '20,000' (also keeps Core.scrub, which blanks runs of four digits, from hiding the number in the Debug_Log line).
  n_: function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); },

  // The next hour as people say it, and how long until then: '3:00 pm (in 23 minutes)'.
  nextHour_: function () {
    var zone = Session.getScriptTimeZone();
    var h = Number(Utilities.formatDate(now_(), zone, 'HH')), m = Number(Utilities.formatDate(now_(), zone, 'mm'));
    var next = (h + 1) % 24, wait = 60 - m;
    return (next % 12 || 12) + ':00 ' + (next < 12 ? 'am' : 'pm') + ' (in ' + wait + ' minute' + (wait === 1 ? '' : 's') + ')';
  },

  message_: function (what) {
    return (what === 'calls'
      ? 'Your account has saved changes or asked other systems for more than ' + RateLimit.n_(RateLimit.WRITES_PER_HOUR) + ' times in this hour.'
      : 'Your changes have added more than ' + RateLimit.n_(RateLimit.LOG_ROWS_PER_HOUR) + ' entries to the Log in this hour.') +
      ' That is far more than real work, so saving is paused for your account in case something is stuck. Searching and reading still work. Try again after ' +
      RateLimit.nextHour_() + '.';
  }
};
