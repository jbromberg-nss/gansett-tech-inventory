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

  // T44: the selection step. Buttons that add a whole group of devices to the
  // selection, which the page keeps (it is not saved). Keys: grade:K, grade:1 ..
  // grade:12, grade:T (Transition Academy, a grade past 12), school:NPS and
  // role:NPS:spare (a role only within its own school).
  GRADE_KEYS: ['K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', 'T'],

  // The grade key a person counts under: only students have one. '' means a
  // student with no usable grade on record.
  gradeKeyOf_: function (person) {
    if (!person || person.role !== 'student') return null;
    if (person.transition) return 'T';
    var tag = Core.gradeTag(person);
    return tag === '' ? '' : tag;
  },

  // The devices a group stands for, or null for a key that is not a button.
  groupSerials_: function (ctx, key) {
    var m = /^(grade|school|role):(.*)$/.exec(String(key || ''));
    if (!m) return null;
    var devs = ctx.devices;
    if (m[1] === 'grade') {
      if (Bulk.GRADE_KEYS.indexOf(m[2]) < 0) return null;
      return devs.filter(function (d) { return d.role === 'assigned' && d.person && Bulk.gradeKeyOf_(ctx.people[d.person]) === m[2]; });
    }
    if (m[1] === 'school') {
      if (Core.SCHOOLS.indexOf(m[2]) < 0) return null;
      return devs.filter(function (d) { return d.school === m[2]; });
    }
    var r = /^([A-Z]+):(.+)$/.exec(m[2]);
    if (!r || Core.SCHOOLS.indexOf(r[1]) < 0 || !Plan.isRole(r[2])) return null;
    return devs.filter(function (d) { return d.school === r[1] && d.role === r[2]; });
  },

  // One read of the record answers every button: its count and its devices (the page
  // keeps them, so a click never waits on the server).
  groups: function () {
    var ctx = Actions.context();
    var grades = Bulk.GRADE_KEYS.map(function (g) {
      var key = 'grade:' + g;
      var serials = Bulk.groupSerials_(ctx, key).map(function (d) { return d.serial; });
      return { key: key, label: g === 'T' ? 'Transition' : g, count: serials.length, serials: serials };
    });
    var schools = {}, roles = {}, order = [];
    ctx.devices.forEach(function (d) {
      if (!d.school) return;
      (schools[d.school] || (schools[d.school] = [])).push(d.serial);
      var k = d.school + ':' + d.role;
      if (!roles[k]) { roles[k] = { key: 'role:' + k, school: d.school, role: d.role, count: 0, serials: [] }; order.push(k); }
      roles[k].count++;
      roles[k].serials.push(d.serial);
    });
    var ungraded = ctx.devices.filter(function (d) {
      return d.role === 'assigned' && d.person && Bulk.gradeKeyOf_(ctx.people[d.person]) === '';
    }).length;
    return {
      grades: grades,
      schools: Core.SCHOOLS.filter(function (x) { return schools[x]; }).map(function (x) { return { key: 'school:' + x, label: x, count: schools[x].length, serials: schools[x] }; }),
      roles: order.map(function (k) { return roles[k]; }),
      ungraded: ungraded
    };
  },

  serials: function (text) {
    var seen = {};
    return String(text || '').toUpperCase().split(/[\s,;"']+/).filter(function (t) {
      if (!/^[A-Z0-9-]{4,30}$/.test(t) || /^SERIAL|^SERVICE|^TAG$/.test(t) || seen[t]) return false;
      seen[t] = true;
      return true;
    });
  },

  // many: preview any size (T44); a run itself still takes at most max.
  plan: function (ctx, action, value, text, many) {
    if (!Bulk.ACTIONS[action]) throw Debug.userError('Pick a bulk action.');
    value = String(value || '').trim();
    if (action === 'school' && Core.SCHOOLS.indexOf(value) < 0) throw Debug.userError('Pick a school.');
    if (action === 'role' && (!Plan.isRole(value) || value === 'assigned')) throw Debug.userError('Pick a role other than Assigned.');
    if (action === 'delete' && !value) throw Debug.userError('Say why these devices are being deleted.');
    var list = Bulk.serials(text);
    if (!list.length) return { ok: false, message: 'No serials found in what was pasted.' };
    var max = action === 'gadmin' ? Bulk.GADMIN_MAX : Bulk.MAX;
    if (list.length > max && !many) return { ok: false, message: 'At most ' + max + ' devices a run' + (action === 'gadmin' ? ' for Google Admin writes' : '') + '; this list has ' + list.length + '. Split it.' };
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
        // A kiosk, equipment or a desktop keeps a room (T46): give it one first (Change room).
        var needs = !after.room && Actions.roomWhy(ctx, after);
        if (needs) { row.status = 'problem'; row.text = 'Give it a room first: a ' + needs + ' needs one.'; return; }
        row.text = d.role + ' → ' + value + (d.person ? '; user removed' : '') + (after.number ? '; number ' + after.number : '');
      } else if (action === 'room') {
        if (d.room === value.slice(0, 60)) { row.status = 'same'; row.text = 'Already room ' + value + '.'; return; }
        after.room = value.slice(0, 60);
        var must = !after.room && Actions.roomWhy(ctx, d);
        if (must) { row.status = 'problem'; row.text = 'A ' + must + ' needs a room: it cannot be blank.'; return; }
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

  // At least this many devices that Rollover would also change, and at least half
  // of the batch; or this many devices unassigned or moved at once. Only a hint.
  ROLLOVER_OVERLAP: 5,
  ROLLOVER_SIZE: 50,

  // "That looks like the year rollover": a note on the preview, never a block.
  rolloverHint: function (ctx, action, changes) {
    var n = changes ? changes.length : 0;
    if (!n || (action !== 'unassign' && action !== 'school')) return '';
    var would = {};
    Rollover.plan(ctx).rows.forEach(function (r) { would[r.serial] = true; });
    var overlap = changes.filter(function (c) { return would[(c.after || c.before).serial]; }).length;
    if (overlap >= Bulk.ROLLOVER_OVERLAP && overlap * 2 >= n) {
      return overlap + ' of these ' + n + ' devices are ones Rollover would change (a student now at another school, or a leaver). ' +
        'Management → Rollover does this from the user list, with counts first. You can still run this.';
    }
    if (n >= Bulk.ROLLOVER_SIZE) {
      return n + ' devices moved or unassigned at once looks like the summer rollover. ' +
        'Management → Rollover works from the user list and shows counts first. You can still run this.';
    }
    return '';
  },

  preview: function (action, value, text) {
    var ctx = Actions.context();
    var p = Bulk.plan(ctx, action, value, text, true);
    if (p.ok) { p.hint = Bulk.rolloverHint(ctx, action, p.changes); p.perRun = Bulk.maxFor(action); }
    delete p.changes;
    return p;
  },

  maxFor: function (action) { return action === 'gadmin' ? Bulk.GADMIN_MAX : Bulk.MAX; },

  // opts.part / opts.of: this run is part n of m of one selection (T44). Each
  // part is its own transaction with its own Undo, named "(run n of m)"; the
  // copies of the whole record go before the first part and after the last.
  run: function (tech, action, value, text, opts) {
    if (action === 'gadmin') {
      var p = Bulk.plan(Actions.context(), action, value, text);
      if (!p.ok) return p;
      if (!p.changes.length) return { ok: false, message: 'Nothing to write: Google Admin already matches.' };
      return Actions.resyncMany(tech, p.changes.map(function (c) { return c.serial; }), {});
    }
    var of = Number(opts && opts.of), part = Number(opts && opts.part);
    var series = Number.isInteger(of) && Number.isInteger(part) && of > 1 && of <= 1000 && part >= 1 && part <= of;
    var base = 'Bulk: ' + Bulk.ACTIONS[action] + (action === 'delete' ? '' : value ? ' to ' + value : '');
    var label = base + (series ? ' (run ' + part + ' of ' + of + ')' : '');
    // A copy of the whole master record before and/or after, as Management → Archive says (T42).
    return Archive.around(tech, base, function () {
      var p = Bulk.plan(Actions.context(), action, value, text);
      return !!(p.ok && p.changes.length);
    }, function () {
      return Actions.run(tech, label, null, function (ctx) {
        var p = Bulk.plan(ctx, action, value, text);
        if (!p.ok) return p;
        if (!p.changes.length) return { ok: false, message: 'Nothing to change.' };
        return p.changes;
      });
    }, series ? { before: part === 1, after: part === of } : null);
  }
};
