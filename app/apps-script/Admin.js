// Admin: Management changes that are not device changes (T14). Each one is a
// transaction of its own in the Log.

var Admin = {
  // Adds a technician or changes their role and home schools.
  // The batch-fix boxes (T61, rule 49) in the order they are shown and checked.
  BATCH_RIGHTS: ['mine', 'move', 'district'],

  // What a technician has ticked until an admin changes it (jbromberg, 2026-12-18).
  BATCH_DEFAULT: ['mine', 'move'],

  // The boxes a Techs row has ticked: blank is the default (In my schools, Move between schools), "none" is every box off,
  // and an admin always has all three.
  batchRights: function (row) {
    if (row && row.role === 'admin') return Admin.BATCH_RIGHTS.slice();
    var words = String((row && row.batchFix) || '').toLowerCase().split(/[\s,]+/).filter(String);
    if (!words.length) return Admin.BATCH_DEFAULT.slice();
    return Admin.BATCH_RIGHTS.filter(function (w) { return words.indexOf(w) >= 0; });
  },

  // May this technician accept a batch fix that moves devices from one school to another?
  // "Anywhere in the district" always; "Move between schools" when the move leaves or
  // enters one of their home schools. "In my schools" alone covers fixes that change
  // nothing about a device's school (none yet), so it never covers a move.
  mayMove: function (tech, from, to) {
    var rights = tech.batch || [];
    if (tech.admin || rights.indexOf('district') >= 0) return true;
    return rights.indexOf('move') >= 0 && (tech.homeSchools.indexOf(from) >= 0 || tech.homeSchools.indexOf(to) >= 0);
  },

  saveTech: function (admin, email, role, homeSchools, batch) {
    email = Actions.email(email);
    if (!/^[a-z0-9._%+-]+@/.test(email) || email.split('@')[1] !== Core.DOMAIN) throw Debug.userError('A technician signs in with a district account.');
    // The account's role as the user list holds it (rule 63: the OU decides); the email's ending only for an address the list does not know.
    var known = Store.read('People').filter(function (p) { return p.email === email; })[0];
    if ((known ? known.role : Core.userRole(email)) === 'student') throw Debug.userError('A student account cannot be a technician.');
    if (role !== 'admin' && role !== 'tech') throw Debug.userError('Pick technician or admin.');
    var schools = String(homeSchools || '').toUpperCase().split(/[\s,]+/).filter(String);
    if (!schools.length) throw Debug.userError('Pick at least one home school.');
    schools.forEach(function (s) { if (Core.SCHOOLS.indexOf(s) < 0) throw Debug.userError('Unknown school.'); });
    var record = { email: email, role: role, homeSchools: schools.join(' ') }, added = false;
    var saved = Store.withLock(function () {
      var techs = Store.read('Techs');
      var row = techs.filter(function (t) { return t.email === email; })[0];
      // The batch-fix boxes: not given means unchanged (a new technician starts with "in my schools").
      var wanted = batch === undefined || batch === null ? Admin.batchRights(row || { role: role }) :
        Admin.BATCH_RIGHTS.filter(function (w) { return String(Array.isArray(batch) ? batch.join(' ') : batch).toLowerCase().split(/[\s,]+/).indexOf(w) >= 0; });
      record.batchFix = wanted.join(' ') === Admin.BATCH_DEFAULT.join(' ') ? '' : wanted.length ? wanted.join(' ') : 'none';
      if (row && row.role === 'admin' && role !== 'admin' && Admin.admins(techs) === 1) throw Debug.userError('Keep at least one admin.');
      var wasBoxes = row ? Admin.batchRights(row).join(' ') : '';
      var nowBoxes = Admin.batchRights({ role: record.role, batchFix: record.batchFix }).join(' ');
      if (row && row.role === record.role && row.homeSchools === record.homeSchools && wasBoxes === nowBoxes) return { ok: true, txId: null };
      var tx = Store.tx(admin.email, row ? 'Change technician' : 'Add technician');
      if (row) {
        tx.update('Techs', row._row, record);
        if (row.role !== record.role) tx.log({ person: email, system: 'Setting', field: 'technician role', old: row.role, 'new': record.role });
        if (row.homeSchools !== record.homeSchools) tx.log({ person: email, system: 'Setting', field: 'home schools', old: row.homeSchools, 'new': record.homeSchools });
        if (row.role === record.role && wasBoxes !== nowBoxes) tx.log({ person: email, system: 'Setting', field: 'batch fix', old: wasBoxes || 'none', 'new': nowBoxes || 'none' });
      } else {
        tx.append('Techs', record);
        tx.log({ person: email, system: 'Setting', field: 'technician', old: '', 'new': role + ' (' + record.homeSchools + ')' });
        added = true;
      }
      Store.commit(tx);
      return { ok: true, txId: tx.id };
    });
    if (added) Exports.shareAiFolderWith_(email); // outside the lock: a Drive call; the new technician reads the AI-safe folder (rule 78)
    return saved;
  },

  removeTech: function (admin, email) {
    email = Actions.email(email);
    if (email === admin.email) throw Debug.userError('Another admin has to remove you.');
    var saved = Store.withLock(function () {
      var techs = Store.read('Techs');
      var row = techs.filter(function (t) { return t.email === email; })[0];
      if (!row) throw Debug.userError('Not on the technicians list.');
      var tx = Store.tx(admin.email, 'Remove technician').del('Techs', row._row)
        .log({ person: email, system: 'Setting', field: 'technician', old: row.role + ' (' + row.homeSchools + ')', 'new': '' });
      Store.commit(tx);
      return { ok: true, txId: tx.id };
    });
    // Outside the lock (Drive calls): the AI-safe folder goes. The full files they saved stay shared with them, and the answer says so.
    var folderGone = Exports.unshareAiFolderFrom_(email);
    saved.message = 'Removed. They can no longer open the page.' + (folderGone ? ' The AI-safe exports folder is no longer shared with them.' : '') +
      ' Files they saved in Drive stay shared with them until someone removes the share in Drive.';
    return saved;
  },

  admins: function (techs) {
    return techs.filter(function (t) { return t.role === 'admin'; }).length;
  }
};
