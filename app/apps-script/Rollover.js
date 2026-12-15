// Management → Rollover (T29, T14): the summer run, for every school at once.
// It reads the user list after the nightly copy has picked up next year's
// schools from IIQ, then:
//   - a student now at another school: their device follows them (its school
//     changes, so GAdmin's OU and location follow), unless the device's school
//     is in ROLLOVER_STAY, where devices stay and become spares;
//   - a deactivated or vanished account (leavers, graduates): unassigned, spare.
// Dry run first, with counts. Each Run writes at most 300 devices as one
// transaction (one Log entry, one Undo), inside Apps Script's 6 minutes; run
// again until nothing is left. Admins only.
//
// Defaults chosen here (T29 still open): devices follow students; staff are
// left alone; a transition-OU student counts as at their listed school.
var Rollover = {
  MAX: 300,

  stays: function () {
    return String(Settings.get('ROLLOVER_STAY') || '').toUpperCase().split(/[\s,;]+/).filter(function (s) { return Core.SCHOOLS.indexOf(s) >= 0; });
  },

  plan: function (ctx) {
    var stay = Rollover.stays();
    var rows = [], changes = [];
    ctx.devices.forEach(function (d) {
      if (d.role !== 'assigned' || !d.person) return;
      var p = ctx.people[d.person];
      var after = Actions.copy(d);
      if (!p || p.suspended) {
        after.person = ''; after.role = 'spare';
        rows.push({ serial: d.serial, person: d.person, kind: 'leaver', from: d.school, to: d.school });
      } else if (p.role === 'student' && Core.SCHOOLS.indexOf(p.school) >= 0 && p.school !== d.school) {
        if (stay.indexOf(d.school) >= 0) {
          after.person = ''; after.role = 'spare';
          rows.push({ serial: d.serial, person: d.person, kind: 'stays', from: d.school, to: p.school });
        } else {
          after.school = p.school;
          rows.push({ serial: d.serial, person: d.person, kind: 'follows', from: d.school, to: p.school });
        }
      } else return;
      changes.push({ before: d, after: after });
    });
    var counts = {};
    rows.forEach(function (r) {
      var k = r.kind === 'leaver' ? 'Leavers at ' + r.from + ': unassigned' : r.kind === 'stays' ? r.from + ' → ' + r.to + ': device stays at ' + r.from + ' as a spare' : r.from + ' → ' + r.to + ': device follows';
      counts[k] = (counts[k] || 0) + 1;
    });
    return { rows: rows, changes: changes, counts: counts, stay: stay };
  },

  preview: function () {
    var p = Rollover.plan(Actions.context());
    return { total: p.rows.length, counts: p.counts, stay: p.stay, rows: p.rows.slice(0, 500), perRun: Rollover.MAX };
  },

  run: function (tech) {
    // Each run is a batch action: a copy of the whole master record before and/or after (T42).
    var res = Archive.around(tech, 'Rollover', function () { return Rollover.plan(Actions.context()).changes.length > 0; }, function () {
      return Actions.run(tech, 'Rollover', null, function (ctx) {
        var p = Rollover.plan(ctx);
        if (!p.changes.length) return { ok: false, message: 'Nothing left to roll over.' };
        return p.changes.slice(0, Rollover.MAX);
      });
    });
    if (res.ok) {
      var left = Rollover.plan(Actions.context()).rows.length;
      res.left = left;
      res.message = (res.devices.length) + ' devices rolled over. ' + (left ? left + ' left: Run again.' : 'Nothing left.') + (res.message === 'Saved.' ? '' : ' ' + res.message);
    }
    return res;
  }
};
