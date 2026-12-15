// Admin: Management changes that are not device changes (T14). Each one is a
// transaction of its own in the Log.

var Admin = {
  // Adds a technician or changes their role and home schools.
  saveTech: function (admin, email, role, homeSchools) {
    email = Actions.email(email);
    if (!/^[a-z0-9._%+-]+@/.test(email) || email.split('@')[1] !== Core.DOMAIN) throw Debug.userError('A technician signs in with a district account.');
    if (Core.userRole(email) === 'student') throw Debug.userError('A student account cannot be a technician.');
    if (role !== 'admin' && role !== 'tech') throw Debug.userError('Pick technician or admin.');
    var schools = String(homeSchools || '').toUpperCase().split(/[\s,]+/).filter(String);
    if (!schools.length) throw Debug.userError('Pick at least one home school.');
    schools.forEach(function (s) { if (Core.SCHOOLS.indexOf(s) < 0) throw Debug.userError('Unknown school.'); });
    var record = { email: email, role: role, homeSchools: schools.join(' ') };
    return Store.withLock(function () {
      var techs = Store.read('Techs');
      var row = techs.filter(function (t) { return t.email === email; })[0];
      if (row && row.role === 'admin' && role !== 'admin' && Admin.admins(techs) === 1) throw Debug.userError('Keep at least one admin.');
      if (row && row.role === record.role && row.homeSchools === record.homeSchools) return { ok: true, txId: null };
      var tx = Store.tx(admin.email, row ? 'Change technician' : 'Add technician');
      if (row) {
        tx.update('Techs', row._row, record);
        if (row.role !== record.role) tx.log({ person: email, system: 'Setting', field: 'technician role', old: row.role, 'new': record.role });
        if (row.homeSchools !== record.homeSchools) tx.log({ person: email, system: 'Setting', field: 'home schools', old: row.homeSchools, 'new': record.homeSchools });
      } else {
        tx.append('Techs', record);
        tx.log({ person: email, system: 'Setting', field: 'technician', old: '', 'new': role + ' (' + record.homeSchools + ')' });
      }
      Store.commit(tx);
      return { ok: true, txId: tx.id };
    });
  },

  removeTech: function (admin, email) {
    email = Actions.email(email);
    if (email === admin.email) throw Debug.userError('Another admin has to remove you.');
    return Store.withLock(function () {
      var techs = Store.read('Techs');
      var row = techs.filter(function (t) { return t.email === email; })[0];
      if (!row) throw Debug.userError('Not on the technicians list.');
      var tx = Store.tx(admin.email, 'Remove technician').del('Techs', row._row)
        .log({ person: email, system: 'Setting', field: 'technician', old: row.role + ' (' + row.homeSchools + ')', 'new': '' });
      Store.commit(tx);
      return { ok: true, txId: tx.id };
    });
  },

  admins: function (techs) {
    return techs.filter(function (t) { return t.role === 'admin'; }).length;
  }
};
