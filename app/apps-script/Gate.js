// Gate: who may call what. Every function the page can call goes through
// serve_(level, ...), and app/test/gate.test.js checks that every public
// function refuses an unknown user.
//
// Levels:
//   tech   anyone on the Techs tab (Search, Audit, Log)
//   admin  a tech whose Role is "admin" (Management)
//   owner  the tool account itself, running from the editor (setupSheet)
//   trigger  a time-driven trigger of this project (jobTick)
//
// The web page runs as the tool account ("execute as me"), so
// Session.getActiveUser() is the signed-in tech and getEffectiveUser() is the
// tool account (PickerWhale ticket 013 verified this with a second account).
//
// The owner level rests on that deployment setting: deployed "Execute as: User accessing the web app" instead, the effective user is
// the signed-in user for everyone, and "active = effective" would pass every caller. So setupSheet pins the tool account in the Script
// Property OWNER_EMAIL, the owner level also needs the caller to be that account, and every page load and call refuses to run while the
// web app runs as anyone else (Gate.deploymentProblem; review 2, m2). app/SETUP.md says which deployment settings the tool assumes.

var Gate = {
  activeEmail: function () {
    try {
      return String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    } catch (e) {
      return '';
    }
  },

  // The tool account the copy was set up as (OWNER_EMAIL, written by setupSheet), or '' for a copy not set up yet.
  pinnedOwner: function () {
    return String(Settings.get('OWNER_EMAIL') || '').trim().toLowerCase();
  },

  // setupSheet and setupTestCopy: the account that runs them is the tool account, from now on. Never overwrites a pin: a different tool
  // account (the old one left) deletes the OWNER_EMAIL Script Property first (app/SETUP.md).
  pinOwner: function (email) {
    if (!Gate.pinnedOwner() && email) Settings.set('OWNER_EMAIL', String(email).trim().toLowerCase());
  },

  // '' when the web app runs as the tool account it was set up as (or no account is pinned yet); else what to tell the person.
  deploymentProblem: function () {
    var pinned = Gate.pinnedOwner();
    if (!pinned) return '';
    var runsAs = '';
    try { runsAs = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase(); } catch (e) { runsAs = ''; }
    if (runsAs === pinned) return '';
    return 'This web app is not running as the tool account it was set up with, so it is closed. The owner redeploys it with Execute as: Me (app/SETUP.md, \u201cPublish\u201d). ' +
      'If the tool account itself changed, the owner deletes the OWNER_EMAIL Script Property and runs setupSheet once.';
  },

  // Where a message sends someone to see what waits for Google Admin: an admin opens Management \u2192 Status; a technician cannot, so the
  // message names who to ask instead.
  statusPlace: function () {
    var t = Gate.tech();
    return t && t.admin ? 'Management \u2192 Status' : 'ask an admin';
  },

  // The signed-in tech, or null.
  tech: function () {
    var email = Gate.activeEmail();
    if (!email || email.split('@')[1] !== Core.DOMAIN) return null;
    var row = Store.read('Techs').filter(function (t) { return t.email.trim().toLowerCase() === email; })[0];
    if (!row) return null;
    return {
      email: email,
      admin: row.role === 'admin',
      homeSchools: row.homeSchools.split(/\s+/).filter(String),
      batch: Admin.batchRights(row)
    };
  },

  require: function (level, event) {
    if (level === 'owner') {
      var me = Gate.activeEmail();
      var owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
      if (!me || me !== owner || (Gate.pinnedOwner() && me !== Gate.pinnedOwner())) throw Debug.userError('Only the tool account can run that.');
      return { email: me, admin: true, homeSchools: [] };
    }
    if (level === 'trigger') {
      var uid = event && event.triggerUid;
      var ours = uid && ScriptApp.getProjectTriggers().some(function (t) { return t.getUniqueId() === String(uid); });
      if (!ours) throw Debug.userError('Only a timed job can run that.');
      return { email: '', admin: true, homeSchools: [] };
    }
    var tech = Gate.tech();
    if (!tech) throw Debug.userError('Not signed in as a tech. Ask an admin to add you.');
    if (level === 'admin' && !tech.admin) throw Debug.userError('Only admins can do that.');
    return tech;
  }
};

// What every execution does before its own work: read the District settings and the Schools and give them to Core. In Apps Script
// each google.script.run call and each trigger is a NEW execution that starts again from the code, so Core starts on the sample
// schools every time (node keeps one context between calls and hid this once: ae4ad8b dropped the Schools.begin() line and every
// call but doGet ran on the samples; round 2 architecture review B1).
function beginExecution_() {
  Settings.begin(); // the Script Properties are read once per execution, here and later (Settings.js)
  District.begin();
  Schools.begin();
  Views.hashMemo_ = null; // the hash key and tokens one execution remembered (Views.hashKey) never reach the next
}

// The ONE entry for an execution: the page (doGet), every page call and every trigger (serve_) go through it, and nothing else calls
// beginExecution_. It opens the read memo (a tab is read from the Sheet at most once inside the execution, Store.memoize), reads the
// settings, then does the work. A read of either settings tab that fails does not fall back to the samples (District.get, Schools.get):
// nothing has run, so `fn` is not called (a timed job simply runs at the next heartbeat), and the page's own entry may turn
// the error into its page (onFail). app/test/every-execution-starts-on-the-master-records-settings.test.js runs every public function
// in a fresh execution and fails for one that reaches its work without this.
function execute_(level, fn, onFail, event) {
  return Store.memoize(function () {
    try {
      beginExecution_();
    } catch (e) {
      var shown = unexpected_('start of the execution', e); // our own messages as written; anything else as a reference
      if (onFail) return onFail(shown);
      throw shown;
    }
    return fn();
  });
}

// Our own errors (UserError) as they are; anything else is logged with a reference and becomes a message holding only the
// reference, so outside text never reaches the tech.
function unexpected_(where, e) {
  if (e && e.name === 'UserError') return e;
  // Letters only, so the scrubber never mistakes a reference for an ID number.
  var ref = Utilities.getUuid().slice(0, 8).replace(/\d/g, function (d) { return 'ghijklmnop'.charAt(Number(d)); });
  Debug.write('error', where, 'ref ' + ref + ': ' + (e && e.name) + ': ' + Debug.what(e));
  return new Error('Something went wrong (ref ' + ref + ').');
}

// Runs one page call: gate first, then the action. Our own errors (UserError)
// reach the page as written; anything else is logged with a reference and the
// page gets only the reference, so outside text never reaches the tech.
// The call is one execution as far as reads go: a tab is read from the Sheet at
// most once inside it (Store.memoize).
function serve_(level, where, fn, event) {
  return execute_(level, function () { return serveOne_(level, where, fn, event); }, null, event);
}

function serveOne_(level, where, fn, event) {
  var who;
  var wrong = level === 'trigger' ? '' : Gate.deploymentProblem(); // a timed job runs as whoever made its trigger: the owner level already proves who
  if (wrong) {
    Debug.refused(where, 'refused: the web app runs as someone else than its tool account');
    throw Debug.userError(wrong);
  }
  try {
    who = Gate.require(level, event);
  } catch (e) {
    Debug.refused(where, 'refused at the ' + level + ' gate: ' + Debug.token(Gate.activeEmail()));
    throw e;
  }
  try {
    if (level === 'tech') RateLimit.enter(where, who); // a runaway technician or page is stopped here (admin calls, timed jobs and the drain are not counted)
    return fn(who);
  } catch (e) {
    throw unexpected_(where, e);
  } finally {
    RateLimit.finish();
  }
}
