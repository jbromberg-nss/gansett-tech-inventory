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

  // Writes to the execution log and the Debug_Log tab. Never throws: a broken
  // log must not hide the fault being logged.
  write: function (level, where, message) {
    var line = Core.scrub(message);
    console.log('[' + level + '] ' + where + ': ' + line);
    try {
      Store.commit({ appends: [{ tab: 'Debug_Log', record: { when: now_().toISOString(), level: level, where: where, message: line } }] });
    } catch (e) {
      console.log('[error] Debug.write: could not write Debug_Log: ' + Core.scrub(e && e.message));
    }
  }
};
