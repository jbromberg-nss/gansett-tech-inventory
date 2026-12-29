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
    var roomIdx = action === 'room' || action === 'school' ? Rooms.index() : {}; // the schools' lists of rooms (Rooms.js)
    var rows = [], changes = [], ouNotes = [], warranty = [], rangeItems = [];
    var today = today_();
    list.forEach(function (serial) {
      var d = ctx.bySerial[serial];
      var row = { serial: serial, status: 'change', text: '' };
      rows.push(row);
      if (!d) {
        row.status = 'problem';
        row.text = Actions.isDeleted(ctx, serial) ? 'It is deleted, so it cannot be changed. Undelete it first.' : 'Not in the record.';
        return;
      }
      // Rule 6: a device in the record with no school or role (only an edit made in the Sheet by hand leaves one) takes no change but its Fill in.
      var lack = Plan.deviceFaults(d, Core.SCHOOLS);
      if (lack.length) {
        row.status = 'problem';
        row.text = 'Pick its ' + lack.map(function (f) { return f.field; }).join(' and ') + ' first: it has ' + lack.map(function (f) { return f.text; }).join(' and ') + ' (Fill in\u2026 on its page or its Audit finding).';
        return;
      }
      var after = Object.assign(Actions.copy(d), {});
      if (action === 'unassign') {
        if (!d.person) { row.status = 'same'; row.text = 'No user.'; return; }
        after.person = '';
        if (d.role === 'assigned') after.role = 'spare';
        row.text = 'Unassign ' + d.person.split('@')[0] + (after.role !== d.role ? '; now spare' : '');
      } else if (action === 'school') {
        if (d.school === value) { row.status = 'same'; row.text = 'Already at ' + value + '.'; return; }
        // Rule 67, as on the device page: a number the new school already holds becomes the next free one there
        // (the preview line says so; running the preview is the confirm). A kiosk's place code has no next number.
        var mv = Plan.numberAtSchool(d, value, working);
        after.school = value;
        if (mv.changed) after.number = mv.number;
        row.text = d.school + ' → ' + value + (mv.changed ? '; ' + d.number + ' is already used at ' + value + ', so ' + (mv.number ? 'it becomes ' + mv.number : 'it has no number there') : '');
        // A room the new school's list does not have stays as it is (nothing is rewritten): Audit lists it, and a room can be picked later.
        var heldRoom = Core.cleanRoom(d.room);
        if (heldRoom && roomIdx[value] && !roomIdx[value][Core.roomKey(heldRoom)]) row.text += '; its room \u201c' + heldRoom + '\u201d is not on ' + value + '\u2019s list of rooms (Audit lists it)';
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
        if (d.role === 'assigned' && value) { row.status = 'problem'; row.text = Core.NO_ROOM_ASSIGNED; return; } // owner decision 2026-12-28: skipped with that reason
        if (d.room === value.slice(0, 60)) { row.status = 'same'; row.text = 'Already room ' + value + '.'; return; }
        after.room = value.slice(0, 60);
        var must = !after.room && Actions.roomWhy(ctx, d);
        if (must) { row.status = 'problem'; row.text = 'A ' + must + ' needs a room: it cannot be blank.'; return; }
        // Each device is checked against its own school's list of rooms, when that school has one.
        var onList = Rooms.verdict(d.school, after.room, roomIdx);
        if (!onList.ok) { row.status = 'problem'; row.text = '\u201c' + onList.room + '\u201d is not on ' + d.school + '\u2019s list of rooms. An admin can add it under Management \u2192 Rooms.'; return; }
        after.room = onList.room;
        row.text = 'Room ' + (d.room || '—') + ' → ' + (after.room || '—');
      } else if (action === 'gadmin') {
        // T29 "bulk annotate": no record change; the record's fields go to Google Admin.
        var c = gcopy[serial];
        if (!c || c.status === 'DEPROVISIONED') { row.status = 'problem'; row.text = 'Not in Google Admin (a Windows device, or deprovisioned).'; return; }
        var want = Plan.gadminTarget(d, d.person ? ctx.people[d.person] || null : null, c.annotatedUser);
        var diff = [['annotatedUser', 'annotatedUser'], ['annotatedLocation', 'annotatedLocation'], ['annotatedAssetId', 'assetId'], ['orgUnitPath', 'orgUnit']].filter(function (f) {
          return want[f[0]] && String(c[f[1]] || '') !== String(want[f[0]]) || f[0] !== 'orgUnitPath' && !want[f[0]] && c[f[1]];
        }).map(function (f) { return Audit.FIELD_NAMES[f[0]] || f[0]; });
        if (!diff.length) { row.status = 'same'; row.text = 'Google Admin already matches.'; return; }
        row.text = 'Write ' + diff.join(', ');
        changes.push({ serial: serial });
        return;
      } else if (action === 'delete') {
        row.text = 'Delete: no user, room or number; Google Admin user, location and Asset ID blanked, then deprovisioned';
        // Rule 57: the same warranty rule as every delete. A reason of no known kind counts as broken.
        var held = Actions.warrantyHold(d, Actions.reasonKind(value), today);
        if (held) {
          row.warranty = held;
          row.text += '. Under warranty until ' + held + ': needs "Delete anyway"';
          warranty.push({ serial: serial, date: held });
        }
        changes.push({ before: d, after: null, reason: 'bulk: ' + value.slice(0, 200), extraLog: held ? [Actions.warrantyLog(held)] : undefined });
        return;
      }
      // T57: a change of role or school may leave the OU where it is (a blank role OU), or is a Windows device's
      // Active Directory OU to move by hand. The preview says so for each such device.
      // Rule 65: a number past its school's range is said on its row and once over the preview (a warning, never a refusal).
      if (after.number && after.number !== d.number && Plan.numbered(after.role)) {
        row.range = Plan.rangeNote(after.role, after.school, after.number);
        if (row.range) rangeItems.push({ role: after.role, school: after.school, number: after.number });
      }
      var note = Plan.ouNote(d, after, Actions.deviceKind(ctx, serial));
      if (note) { row.ou = note.text; ouNotes.push({ serial: serial, note: note }); }
      working = working.map(function (o) { return o.serial === serial ? after : o; });
      changes.push({ before: d, after: after });
    });
    var count = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
    return { ok: true, rows: rows, changes: changes, ouLines: Actions.ouLines(ouNotes), rangeLines: Plan.rangeNotes(rangeItems), warranty: warranty, counts: { change: count('change'), same: count('same'), problem: count('problem') } };
  },

  // A delete run that names devices still under warranty is refused until the admin has confirmed "Delete anyway" for them
  // (rule 57). The answer carries the serials the preview named, `warrantyOk: ['SER1', 'SER2']`, and covers those devices only: a
  // device that came under warranty since (the weekly Dell check) is a fresh refusal naming every device now under warranty.
  // Nothing is written, no copy is made. `warranty` is the earliest end date.
  warrantyRefusal_: function (list) {
    var first = list.map(function (w) { return w.date; }).sort()[0];
    return { ok: false, warranty: first, warrantyDevices: list.map(function (w) { return w.serial; }),
      message: list.length + (list.length === 1 ? ' device is' : ' devices are') + ' still under warranty (' + list.slice(0, 3).map(function (w) { return w.serial + ' until ' + w.date; }).join(', ') +
        (list.length > 3 ? ', and more' : '') + '). Nothing was written: confirm "Delete anyway" for ' + (list.length === 1 ? 'it' : 'them') + ' first.' };
  },

  // Whether the admin's "Delete anyway" names every device in the list that is under warranty now.
  // @param {Object} opts the run's options (warrantyOk: the serials the admin confirmed)
  // @param {{serial: string}[]} list the devices under warranty at this moment
  warrantyCovered_: function (opts, list) {
    var shown = opts && Array.isArray(opts.warrantyOk) ? opts.warrantyOk.map(String) : [];
    return list.every(function (w) { return shown.indexOf(w.serial) >= 0; });
  },

  // This many devices unassigned or moved at once looks like the summer changeover, which is not a
  // bulk action's job (T62): a hint on the preview, never a block.
  ROLLOVER_SIZE: 50,

  // "That looks like the summer rollover": a note on the preview, never a block. The summer checklist
  // (Management → Rollover) lists what to do in Google Admin; devices follow their students through
  // Audit's batch finding (T61).
  rolloverHint: function (ctx, action, changes) {
    var n = changes ? changes.length : 0;
    if (n < Bulk.ROLLOVER_SIZE || (action !== 'unassign' && action !== 'school')) return '';
    return n + ' devices moved or unassigned at once looks like the summer rollover. ' +
      'An admin\u2019s Management → Rollover lists the class-year OU steps to do in Google Admin, and Audit’s batch finding moves a whole class’s devices with their students. You can still run this.';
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
    if (action === 'delete') {
      var pre = Bulk.plan(Actions.context(), action, value, text);
      if (pre.ok && pre.warranty.length && !Bulk.warrantyCovered_(opts, pre.warranty)) return Bulk.warrantyRefusal_(pre.warranty);
    }
    var of = Number(opts && opts.of), part = Number(opts && opts.part);
    var series = Number.isInteger(of) && Number.isInteger(part) && of > 1 && of <= 1000 && part >= 1 && part <= of;
    // An Audit batch fix (opts.batch) is named for itself: who may undo it is the ticked technician or an admin, a Bulk run's is an admin (rule 89).
    // The action text is fixed words only: what was typed (a room) is in the rows of each device it changed, never in a name that
    // reaches the AI-safe Log, a problem report or a Drive file name.
    var base = (opts && opts.batch ? 'Batch fix: ' : 'Bulk: ') + Bulk.ACTIONS[action];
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
        if (action === 'delete' && p.warranty.length && !Bulk.warrantyCovered_(opts, p.warranty)) return Bulk.warrantyRefusal_(p.warranty);
        return p.changes;
      });
    }, series ? { before: part === 1, after: part === of } : null);
  }
};
