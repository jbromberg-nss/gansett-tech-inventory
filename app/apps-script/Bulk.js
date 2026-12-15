// Management → Bulk actions (T29): one change to many devices. Paste serials
// (any separator; a CSV's serial column works too), pick the change, preview
// each device as Change / No change / Problem, then run it as ONE transaction:
// one Log entry with a count, and one Undo for the whole run.
//
// Defaults chosen here (T29 still open): admins only; at most 300 devices a
// run (GAdmin is written per device inside the 6-minute limit); the changes
// follow the single-device rules (unassign makes an assigned device a spare;
// a non-assigned role clears the user; numbered roles get the next free
// number; delete archives and deprovisions, like Delete on a device page).
var Bulk = {
  MAX: 300,
  ACTIONS: {
    unassign: 'Unassign', school: 'Change school', role: 'Change role', room: 'Change room', 'delete': 'Delete',
    gadmin: 'Write the record to Google Admin'
  },
  GADMIN_MAX: 100, // one Google Admin read and write per device inside the 6-minute limit

  serials: function (text) {
    var seen = {};
    return String(text || '').toUpperCase().split(/[\s,;"']+/).filter(function (t) {
      if (!/^[A-Z0-9-]{4,30}$/.test(t) || /^SERIAL|^SERVICE|^TAG$/.test(t) || seen[t]) return false;
      seen[t] = true;
      return true;
    });
  },

  plan: function (ctx, action, value, text) {
    if (!Bulk.ACTIONS[action]) throw Debug.userError('Pick a bulk action.');
    value = String(value || '').trim();
    if (action === 'school' && Core.SCHOOLS.indexOf(value) < 0) throw Debug.userError('Pick a school.');
    if (action === 'role' && (!Plan.isRole(value) || value === 'assigned')) throw Debug.userError('Pick a role other than Assigned.');
    if (action === 'delete' && !value) throw Debug.userError('Say why these devices are being deleted.');
    var list = Bulk.serials(text);
    if (!list.length) return { ok: false, message: 'No serials found in what was pasted.' };
    var max = action === 'gadmin' ? Bulk.GADMIN_MAX : Bulk.MAX;
    if (list.length > max) return { ok: false, message: 'At most ' + max + ' devices a run' + (action === 'gadmin' ? ' for Google Admin writes' : '') + '; this list has ' + list.length + '. Split it.' };
    var gcopy = action === 'gadmin' ? Views.byKey(Store.read('GAdmin_Copy'), 'serial') : {};
    var working = ctx.devices.slice();
    var rows = [], changes = [];
    list.forEach(function (serial) {
      var d = ctx.bySerial[serial];
      var row = { serial: serial, status: 'change', text: '' };
      rows.push(row);
      if (!d) { row.status = 'problem'; row.text = 'Not in the record.'; return; }
      var after = Object.assign(Actions.copy(d), {});
      if (action === 'unassign') {
        if (!d.person) { row.status = 'same'; row.text = 'No user.'; return; }
        after.person = '';
        if (d.role === 'assigned') after.role = 'spare';
        row.text = 'Unassign ' + d.person.split('@')[0] + (after.role !== d.role ? '; now spare' : '');
      } else if (action === 'school') {
        if (d.school === value) { row.status = 'same'; row.text = 'Already at ' + value + '.'; return; }
        if (d.number && working.some(function (o) { return o.school === value && o.number === d.number && o.serial !== serial; })) {
          row.status = 'problem'; row.text = d.number + ' is already used at ' + value + '.'; return;
        }
        after.school = value;
        row.text = d.school + ' → ' + value;
      } else if (action === 'role') {
        if (d.role === value) { row.status = 'same'; row.text = 'Already ' + value + '.'; return; }
        after.role = value;
        after.person = '';
        after.number = Plan.numbered(value) ? Plan.nextFreeNumber(value, d.school, working) : '';
        row.text = d.role + ' → ' + value + (d.person ? '; user removed' : '') + (after.number ? '; number ' + after.number : '');
      } else if (action === 'room') {
        if (d.room === value.slice(0, 60)) { row.status = 'same'; row.text = 'Already room ' + value + '.'; return; }
        after.room = value.slice(0, 60);
        row.text = 'Room ' + (d.room || '—') + ' → ' + (after.room || '—');
      } else if (action === 'gadmin') {
        // T29 "bulk annotate": no record change; the record's fields go to Google Admin.
        var c = gcopy[serial];
        if (!c || c.status === 'DEPROVISIONED') { row.status = 'problem'; row.text = 'Not in Google Admin (a Windows device, or deprovisioned).'; return; }
        var want = Plan.gadminTarget(d, d.person ? ctx.people[d.person] || null : null);
        var diff = [['annotatedUser', 'annotatedUser'], ['annotatedLocation', 'annotatedLocation'], ['annotatedAssetId', 'assetId'], ['orgUnitPath', 'orgUnit']].filter(function (f) {
          return want[f[0]] && String(c[f[1]] || '') !== String(want[f[0]]) || f[0] !== 'orgUnitPath' && !want[f[0]] && c[f[1]];
        }).map(function (f) { return Audit.FIELD_NAMES[f[0]] || f[0]; });
        if (!diff.length) { row.status = 'same'; row.text = 'Google Admin already matches.'; return; }
        row.text = 'Write ' + diff.join(', ');
        changes.push({ serial: serial });
        return;
      } else if (action === 'delete') {
        row.text = 'Archive and deprovision in Google Admin';
        changes.push({ before: d, after: null, reason: 'bulk: ' + value.slice(0, 200) });
        return;
      }
      working = working.map(function (o) { return o.serial === serial ? after : o; });
      changes.push({ before: d, after: after });
    });
    var count = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
    return { ok: true, rows: rows, changes: changes, counts: { change: count('change'), same: count('same'), problem: count('problem') } };
  },

  preview: function (action, value, text) {
    var p = Bulk.plan(Actions.context(), action, value, text);
    delete p.changes;
    return p;
  },

  run: function (tech, action, value, text) {
    if (action === 'gadmin') {
      var p = Bulk.plan(Actions.context(), action, value, text);
      if (!p.ok) return p;
      if (!p.changes.length) return { ok: false, message: 'Nothing to write: Google Admin already matches.' };
      return Actions.resyncMany(tech, p.changes.map(function (c) { return c.serial; }), {});
    }
    return Actions.run(tech, 'Bulk: ' + Bulk.ACTIONS[action] + (action === 'delete' ? '' : value ? ' to ' + value : ''), null, function (ctx) {
      var p = Bulk.plan(ctx, action, value, text);
      if (!p.ok) return p;
      if (!p.changes.length) return { ok: false, message: 'Nothing to change.' };
      return p.changes;
    });
  }
};
