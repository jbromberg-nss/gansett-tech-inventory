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

var Gate = {
  activeEmail: function () {
    try {
      return String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    } catch (e) {
      return '';
    }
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
      homeSchools: row.homeSchools.split(/\s+/).filter(String)
    };
  },

  require: function (level, event) {
    if (level === 'owner') {
      var me = Gate.activeEmail();
      var owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
      if (!me || me !== owner) throw Debug.userError('Only the tool account can run that.');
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

// Runs one page call: gate first, then the action. Our own errors (UserError)
// reach the page as written; anything else is logged with a reference and the
// page gets only the reference, so outside text never reaches the tech.
function serve_(level, where, fn, event) {
  var who;
  District.begin();
  try {
    who = Gate.require(level, event);
  } catch (e) {
    Debug.write('warn', where, 'refused at the ' + level + ' gate: ' + Debug.token(Gate.activeEmail()));
    throw e;
  }
  try {
    return fn(who);
  } catch (e) {
    if (e && e.name === 'UserError') throw e;
    // Letters only, so the scrubber never mistakes a reference for an ID number.
    var ref = Utilities.getUuid().slice(0, 8).replace(/\d/g, function (d) { return 'ghijklmnop'.charAt(Number(d)); });
    Debug.write('error', where, 'ref ' + ref + ': ' + (e && e.name) + ': ' + (e && e.message));
    throw new Error('Something went wrong (ref ' + ref + ').');
  }
}
