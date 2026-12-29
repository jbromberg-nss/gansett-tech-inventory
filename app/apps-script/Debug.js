// Debug: identity-free fault logging and the errors the page may show.
//
// Rule (CONTEXT.md "Identity-free"): a debug line or error message never holds
// a name, email, username, student number or staff ID. Use Debug.token(email)
// for a person. app/test/run.js scans every line the suite logs and every error
// message it sees, and fails if fixture identity shows up.

var Debug = {
  // A tech-facing error whose message we wrote ourselves (identity-free).
  userError: function (message) {
    var e = new Error(message);
    e.name = 'UserError';
    return e;
  },

  token: function (email) {
    var e = String(email || '').trim().toLowerCase();
    if (!e) return 'nobody';
    var bytes = Utilities.computeHmacSha256Signature(e, Settings.tokenKey());
    return Core.personToken(e, bytes);
  },

  // The words of a caught error for a log line. An error the language itself raises (a TypeError) can carry a value that came from the
  // page after the last quote the scrubber looks at ("Cannot use 'in' operator to search for 'name' in Vandelay"), so for those only the
  // name and the first places in the code are kept. A service's own error and Google's say what failed in words that hold no page value.
  what: function (e) {
    if (e && /^(TypeError|RangeError|ReferenceError|SyntaxError|URIError|EvalError)$/.test(e.name)) {
      var at = String(e.stack || '').split('\n').filter(function (l) { return /^\s+at /.test(l); }).slice(0, 3).map(function (l) {
        var m = /^\s*at (?:(.*?) \()?(?:.*[\/\\])?([^\/\\():]*)[^\/\\()]*\)?$/.exec(l);
        return m ? (m[1] ? m[1] + ' ' : '') + '(' + m[2] + ')' : '';
      }).filter(String).join(' < ');
      return '(message withheld)' + (at ? ' at ' + at : '');
    }
    return String(e && e.message);
  },

  // What a value looks like, for a debug line about a value that broke
  // something: '<text 10 chars: 0 letters, 6 digits, marks $,., space at an end>'.
  shape: function (value) { return Core.shape(value); },

  // The newest rows Debug_Log keeps. A write that would leave it over KEEP + SLACK rows drops the oldest first, in the same request,
  // so the tab holds KEEP rows after it and is not trimmed again for SLACK more writes.
  KEEP: 2000,
  SLACK: 500,
  REFUSAL_SECONDS: 60,

  // Writes to the execution log and the Debug_Log tab. Never throws: a broken
  // log must not hide the fault being logged. Every line goes to the execution log; the tab is a Sheets request
  // (60 a minute for the whole tool), so opts.limit writes the tab row at most once a minute for each level and place,
  // and the tab keeps only its newest KEEP rows.
  write: function (level, where, message, opts) {
    var line = Core.scrub(message);
    console.log('[' + level + '] ' + where + ': ' + line);
    try {
      if (opts && opts.limit) {
        var cache = CacheService.getScriptCache(), key = 'dbg:' + level + ':' + where;
        if (cache.get(key)) return;
        cache.put(key, '1', Debug.REFUSAL_SECONDS);
      }
      var change = { appends: [{ tab: 'Debug_Log', record: { when: now_().toISOString(), level: level, where: where, message: line } }] };
      var rows = Math.max(0, Store.sheet('Debug_Log').getLastRow() - 1);
      if (rows > Debug.KEEP + Debug.SLACK) change.deleteRanges = [{ tab: 'Debug_Log', from: 2, to: rows + 1 - Debug.KEEP + 1 }];
      Store.commit(change);
    } catch (e) {
      console.log('[error] Debug.write: could not write Debug_Log: ' + Core.scrub(e && e.message));
    }
  },

  // A page load or call turned away at a gate. Any account on the domain can cause one by opening the page, so the tab row is limited
  // (one a minute for each place); the execution log still has every one.
  refused: function (where, message) { Debug.write('warn', where, message, { limit: true }); }
};
