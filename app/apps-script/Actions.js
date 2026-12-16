// Actions: every change a technician makes, as one transaction.
//
// 1. Under the script lock (held briefly, never around a GAdmin call, T06):
//    read the record, refuse if a device changed since the technician looked,
//    plan the new records, and commit the record change with its Log rows in
//    one atomic batchUpdate.
// 2. After the lock: for each device in GAdmin, write only the fields that
//    differ from what the record now says (ADR-0004), and save that device's
//    result (done, refused, unknown = "check it") to the Log before the next
//    GAdmin call (T05). While Google Admin writes are off (T37) the GAdmin half
//    waits instead.
//
// Results go back to the page as plain objects. A refusal the technician can
// act on (stale, number taken, warranty) is a result with ok: false, not an
// error, because it may name another technician and errors stay identity-free.

var Actions = {
  REASONS: ['lost', 'broken', 'e-waste', 'other'],

  // Everything an action reads, once, under the lock.
  context: function () {
    var devices = Store.read('Devices');
    var peopleRows = Store.read('People');
    var people = {};
    peopleRows.forEach(function (p) { people[p.email] = Actions.person(p); });
    var bySerial = {};
    devices.forEach(function (d) { bySerial[d.serial] = d; });
    return { devices: devices, people: people, bySerial: bySerial };
  },

  person: function (row) {
    if (!row) return null;
    return {
      email: row.email, firstName: row.firstName, lastName: row.lastName, role: row.role,
      secondId: row.secondId, grade: row.grade, school: row.school, transition: row.transition === 'yes',
      suspended: row.suspended === 'yes'
    };
  },

  serial: function (s) { return String(s == null ? '' : s).trim().toUpperCase(); },
  email: function (s) { return String(s == null ? '' : s).trim().toLowerCase(); },
  // aa:bb:cc:dd:ee:ff, or '' when it is not a MAC.
  mac: function (s) {
    var hex = String(s == null ? '' : s).toLowerCase().replace(/[^0-9a-f]/g, '');
    return hex.length === 12 ? hex.match(/../g).join(':') : '';
  },

  device: function (ctx, serial) {
    var d = ctx.bySerial[Actions.serial(serial)];
    if (!d) throw Debug.userError('No device with serial ' + Actions.serial(serial) + ' in inventory.');
    return d;
  },

  // The device's PDQ_Copy row, read once per context (T46: a desktop is a PDQ chassis).
  pdqRow: function (ctx, serial) {
    if (!ctx.pdqBySerial) ctx.pdqBySerial = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    return ctx.pdqBySerial[serial] || null;
  },

  // Why this device needs a room ('kiosk', 'equipment', 'desktop') or '' (T46).
  roomWhy: function (ctx, d) {
    return Core.roomWhy(d, null) || Core.roomWhy(d, Actions.pdqRow(ctx, d.serial));
  },

  needRoom: function (why) {
    return { ok: false, needRoom: true, why: why, message: 'Type the room. A ' + why + ' needs one.' };
  },

  copy: function (d) {
    var o = {};
    Object.keys(d).forEach(function (k) { if (k !== '_row') o[k] = d[k]; });
    return o;
  },

  // A device the technician acted on changed since they looked: the page sends
  // each device's Updated stamp as it saw it.
  stale: function (ctx, seen) {
    var out = [];
    Object.keys(seen || {}).forEach(function (serial) {
      var d = ctx.bySerial[Actions.serial(serial)];
      if (d && String(seen[serial]) !== d.updated) out.push(d.serial);
    });
    if (!out.length) return null;
    // The newest Record entry of each: find the rows from two columns, then read just those.
    var want = {}, lastRow = {};
    out.forEach(function (s) { want[s] = true; });
    Store.findLogRows(['serial', 'system'], function (o, row) {
      if (o.system === 'Record' && want[o.serial]) lastRow[o.serial] = row;
      return false;
    });
    var bySerial = {};
    Store.readLogRows(Object.keys(lastRow).map(function (s) { return lastRow[s]; })).forEach(function (r) { bySerial[r.serial] = r; });
    return out.map(function (serial) {
      var last = bySerial[serial] || null;
      return { serial: serial, by: last ? last.tech : '', when: last ? last.when : '', action: last ? last.action : '' };
    });
  },

  // --- deleted devices (T47) ---------------------------------------------------------

  // What Google Admin and PDQ last said about a device, from the nightly copies, as one line of
  // text. Saved on the Deleted_Devices row at the moment of deletion (the copies drop it within
  // a day). Empty when neither system listed it.
  lastKnown: function (serial) {
    function pairs(list) { return list.filter(function (x) { return x[1]; }).map(function (x) { return x[0] + ' ' + x[1]; }).join('; '); }
    var g = Store.read('GAdmin_Copy').filter(function (x) { return x.serial === serial; })[0];
    var w = Store.read('PDQ_Copy').filter(function (x) { return x.serial === serial; })[0];
    var out = [];
    if (g) out.push('Google Admin: ' + pairs([['OU', g.orgUnit], ['status', g.status], ['last user', g.latestUser], ['last sync', String(g.lastSync || '').slice(0, 10)],
      ['MAC', g.wifiMac || g.ethernetMac], ['model', g.model]]));
    if (w) out.push('PDQ: ' + pairs([['hostname', w.hostname], ['last user', w.lastUser], ['last seen', String(w.lastSeen || '').slice(0, 10)],
      ['MAC', w.mac], ['model', w.model], ['chassis', w.chassis]]));
    return out.join(' | ').slice(0, 1000);
  },

  // The Log entry's old value when a device comes back: when it was deleted, why, by whom,
  // and what was last known, so a later delete does not lose them.
  DELETED_AT: /^deleted (\S+) by (\S+); reason: ([\s\S]*?)(?:; last known: ([\s\S]*))?$/,
  deletedText: function (a) {
    return 'deleted ' + (a.deleted || '?') + ' by ' + (a.deletedBy || '?') + '; reason: ' + (a.reason || '') +
      (a.lastKnown ? '; last known: ' + a.lastKnown : '');
  },
  parseDeleted: function (text) {
    var m = Actions.DELETED_AT.exec(String(text || ''));
    return m ? { deleted: m[1] === '?' ? '' : m[1], deletedBy: m[2] === '?' ? '' : m[2], reason: m[3], lastKnown: m[4] || '' } : null;
  },

  // A Deleted_Devices row from before Deleted_By existed: who deleted it is in the Log, under
  // the row's Tx_Id. Run by setupSheet after the column is added; touches only blank cells.
  backfillDeletedBy: function (techEmail) {
    var rows = Store.read('Deleted_Devices').filter(function (a) { return !a.deletedBy && a.txId; });
    if (!rows.length) return 0;
    var wanted = {};
    rows.forEach(function (a) { wanted[a.txId] = true; });
    var by = {};
    Store.readLogRows(Store.findLogRows(['txId'], function (o) { return wanted[o.txId]; })).forEach(function (r) { by[r.txId] = r.tech; });
    var tx = Store.tx(techEmail, 'Fill in Deleted_By');
    var n = 0;
    rows.forEach(function (a) {
      if (!by[a.txId]) return;
      tx.update('Deleted_Devices', a._row, Object.assign({}, a, { deletedBy: by[a.txId] }));
      n++;
    });
    if (n) Store.withLock(function () { Store.commit(tx); });
    return n;
  },

  // Runs one transaction. plan(ctx) returns a list of changes:
  //   { before: record|null, after: record|null, reason?, deleted? }
  //   before and after   an edit
  //   after null         delete: the record moves to Deleted_Devices (reason)
  //   before null        a new device, or (deleted = the Archive row) an undelete
  // or { ok: false, ... } to refuse without writing.
  run: function (tech, action, seen, plan) {
    var done = Store.withLock(function () {
      var ctx = Actions.context();
      var stale = Actions.stale(ctx, seen);
      if (stale) return { refused: { ok: false, stale: stale } };
      var changes = plan(ctx);
      if (changes && changes.ok === false) return { refused: changes };
      var tx = Store.tx(tech.email, action);
      var stamp = tx.when;
      var used = [];
      changes.forEach(function (c) {
        var serial = (c.after || c.before).serial;
        var fields = Plan.diff(c.before, c.after);
        var about = (c.after && c.after.person) || (c.before && c.before.person) || '';
        if (c.before && c.after) {
          if (!fields.length) return;
          c.after.updated = stamp;
          tx.update('Devices', c.before._row, c.after);
        } else if (!c.after) {
          tx.del('Devices', c.before._row);
          // A re-delete by Undo carries the original date, deleter and last-known text (c.was).
          var was = c.was || {};
          tx.append('Deleted_Devices', Object.assign(Actions.copy(c.before), {
            deleted: was.deleted || stamp, reason: c.reason, txId: tx.id,
            deletedBy: was.deletedBy || tech.email, lastKnown: was.lastKnown == null ? (c.lastKnown || '') : was.lastKnown
          }));
          fields = [{ field: 'inventory', old: 'in', 'new': 'deleted: ' + c.reason }];
        } else {
          c.after.updated = stamp;
          tx.append('Devices', c.after);
          if (c.deleted) tx.del('Deleted_Devices', c.deleted._row);
          fields = [{ field: 'inventory', old: c.deleted ? Actions.deletedText(c.deleted) : '', 'new': 'in' }].concat(Plan.diff(c.deleted || null, c.after));
        }
        fields.forEach(function (f) {
          var person = f.field === 'person' ? (f['new'] || f.old) : about;
          tx.log({ serial: serial, person: person, system: 'Record', field: f.field, old: f.old, 'new': f['new'] });
        });
        c.fields = fields;
        used.push(c);
      });
      if (!used.length) return { tx: null, changes: [], ctx: ctx };
      Store.commit(tx);
      return { tx: tx, changes: used, ctx: ctx };
    });
    if (done.refused) return done.refused;
    if (!done.tx) return { ok: true, txId: null, devices: [], message: 'Nothing to change.' };
    var results = done.changes.map(function (c) { return Actions.syncGAdmin(tech, done.tx, c, done.ctx.people); });
    return Actions.report(done.tx, results);
  },

  report: function (tx, results) {
    var waiting = results.some(function (r) { return r.gadmin === 'waiting'; });
    var trouble = results.filter(function (r) { return r.gadmin === 'refused' || r.gadmin === 'unknown'; });
    var message = 'Saved.';
    if (trouble.length) {
      message = 'Saved in the master record. Google Admin ' + trouble.map(function (r) {
        return (r.gadmin === 'unknown' ? 'may not have taken ' : 'refused ') + r.serial;
      }).join(', ') + ': check it in the Log.';
    }
    if (waiting) message += ' Google Admin waits: writes are off.';
    return { ok: true, txId: tx.id, devices: results, message: message };
  },

  // --- GAdmin -------------------------------------------------------------

  writesOn: function () {
    var w = Actions.writes();
    return w.on;
  },

  writes: function () {
    var raw = Settings.get('GADMIN_WRITES');
    if (!raw) return { on: true };
    try { return JSON.parse(raw); } catch (e) { return { on: false, why: 'The writes setting is unreadable.' }; }
  },

  // Brings one device's GAdmin copy in line with its record after a change.
  // Returns { serial, gadmin: 'done'|'refused'|'unknown'|'waiting'|'none'|'same' }.
  syncGAdmin: function (tech, tx, change, people) {
    var rec = change.after || change.before;
    var serial = rec.serial;
    var g = Services.gadmin();
    var live;
    try {
      live = g.getDevice(serial);
    } catch (e) {
      Actions.logGAdmin(tx, serial, rec.person, [{ field: 'read', old: '', 'new': '', result: 'unknown' }]);
      return { serial: serial, gadmin: 'unknown' };
    }
    if (!live) return { serial: serial, gadmin: 'none' };
    var writesOn = Actions.writesOn();
    var rows = [];
    var outcome = 'same';

    if (!change.after) {
      if (String(live.status).toUpperCase() === 'DEPROVISIONED') return { serial: serial, gadmin: 'same' };
      var r0 = { field: 'deprovision', old: live.status || '', 'new': 'DEPROVISIONED' };
      if (!writesOn) { r0.result = 'waiting'; outcome = 'waiting'; }
      else {
        r0.result = Actions.call(function () { g.deprovisionDevice(serial, 'retiring_device'); });
        outcome = r0.result;
      }
      rows.push(r0);
    } else {
      if (String(live.status).toUpperCase() === 'DEPROVISIONED') return { serial: serial, gadmin: 'none' };
      var person = change.after.person ? people[change.after.person] || null : null;
      var target = Plan.gadminTarget(change.after, person);
      var techRow = people[tech.email];
      // A resync changes nothing in the record, so it adds no history line.
      // The history line names a previous owner who has left the user list too (T48).
      var named = people;
      if (!change.resync && change.fields.some(function (f) { return f.field === 'person' && ((f.old && !people[f.old]) || (f['new'] && !people[f['new']])); })) {
        named = Object.assign({}, Views.formerMap(), people);
      }
      var lines = change.resync ? [] : [Plan.historyLine(tx.when, Plan.phrase(tx.action, change.fields, named), techRow ? techRow.lastName : tech.email.split('@')[0])];
      target.notes = Plan.notesWithHistory(change.after.notes, lines.concat(Plan.parseHistory(live.notes)));
      var patch = {};
      ['annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes'].forEach(function (f) {
        if ((live[f] || '') !== target[f]) { patch[f] = target[f]; rows.push({ field: f, old: live[f] || '', 'new': target[f] }); }
      });
      var move = target.orgUnitPath && target.orgUnitPath !== live.orgUnitPath;
      if (move) rows.push({ field: 'orgUnitPath', old: live.orgUnitPath || '', 'new': target.orgUnitPath });
      if (!rows.length) return { serial: serial, gadmin: 'same' };
      if (!writesOn) {
        rows.forEach(function (r) { r.result = 'waiting'; });
        outcome = 'waiting';
      } else {
        var results = [];
        if (Object.keys(patch).length) {
          var pr = Actions.call(function () { g.patchDevice(serial, patch); });
          rows.forEach(function (r) { if (r.field !== 'orgUnitPath') r.result = pr; });
          results.push(pr);
        }
        if (move) {
          var mr;
          try {
            var ans = g.moveDevices([serial], target.orgUnitPath)[0] || {};
            mr = ans.result || 'unknown';
          } catch (e) { mr = Actions.classify(e); }
          rows.forEach(function (r) { if (r.field === 'orgUnitPath') r.result = mr; });
          results.push(mr);
        }
        outcome = results.indexOf('unknown') >= 0 ? 'unknown' : results.indexOf('refused') >= 0 ? 'refused' : 'done';
      }
    }
    Actions.logGAdmin(tx, serial, rec.person, rows, outcome === 'waiting');
    return { serial: serial, gadmin: outcome };
  },

  // One GAdmin call: 'done', 'refused' (Google said no: nothing changed) or
  // 'unknown' (timeout or server error: it may or may not have happened).
  call: function (fn) {
    try { fn(); return 'done'; } catch (e) { return Actions.classify(e); }
  },

  classify: function (e) {
    var s = e && e.status;
    if (typeof s === 'number' && s >= 400 && s < 500) return 'refused';
    Debug.write('warn', 'gadmin', 'write result unknown: ' + (e && e.message));
    return 'unknown';
  },

  // The device's GAdmin rows, saved before the next device's GAdmin call.
  // GAdmin field written -> GAdmin_Copy column.
  COPY_FIELD: { annotatedUser: 'annotatedUser', annotatedLocation: 'annotatedLocation', annotatedAssetId: 'assetId',
    notes: 'notes', orgUnitPath: 'orgUnit', deprovision: 'status' },

  logGAdmin: function (tx, serial, person, rows, wait) {
    var change = { appends: [] };
    rows.forEach(function (r) {
      change.appends.push({ tab: 'Log', record: {
        txId: tx.id, when: tx.when, tech: tx.tech, action: tx.action, serial: serial, person: person || '',
        system: 'GAdmin', field: r.field, old: r.old, 'new': r['new'], result: r.result || 'unknown'
      } });
    });
    // What GAdmin took goes into the nightly copy at once, so Audit and the
    // Search list show it before the next copy runs.
    var took = rows.filter(function (r) { return r.result === 'done' && Actions.COPY_FIELD[r.field]; });
    if (took.length) {
      var copyRow = Store.read('GAdmin_Copy').filter(function (c) { return c.serial === serial; })[0];
      if (copyRow) {
        var rec = Object.assign({}, copyRow);
        took.forEach(function (r) { rec[Actions.COPY_FIELD[r.field]] = r['new']; });
        change.updates = [{ tab: 'GAdmin_Copy', row: copyRow._row, record: rec }];
      }
    }
    if (wait) {
      var already = Store.read('Waiting').some(function (w) { return w.serial === serial; });
      if (!already) change.appends.push({ tab: 'Waiting', record: { serial: serial, since: tx.when, txId: tx.id, tech: tx.tech } });
    }
    Store.commit(change);
  },

  // --- the actions ----------------------------------------------------------

  requirePerson: function (ctx, email) {
    var p = ctx.people[Actions.email(email)];
    if (!p) throw Debug.userError('No user with that email in the master record’s user list.');
    return p;
  },

  // A device gets a person: it becomes theirs (role assigned, number freed).
  // opts.others: 'keep' (default) or 'spare' — the person's other devices.
  assign: function (tech, serial, email, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Assign', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var p = Actions.requirePerson(ctx, email);
      var out = [{ before: d, after: Object.assign(Actions.copy(d), { person: p.email, role: 'assigned', number: '' }) }];
      if (opts.others === 'spare') {
        ctx.devices.forEach(function (o) {
          if (o.person === p.email && o.serial !== d.serial) out.push({ before: o, after: Object.assign(Actions.copy(o), { person: '', role: 'spare' }) });
        });
      }
      return out;
    });
  },

  unassign: function (tech, serial, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Unassign', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      if (!d.person) return { ok: false, message: d.serial + ' has no assigned user.' };
      var after = Object.assign(Actions.copy(d), { person: '' });
      if (d.role === 'assigned') after.role = 'spare';
      return [{ before: d, after: after }];
    });
  },

  // Triangle swap (CONTEXT.md, T09 round 15: "triangle swaps stay an Audit fix"):
  // three assigned devices pass their users round, one transaction. moves =
  // [{ serial, person }] x 3; the three new users must be the three current ones.
  triangle: function (tech, moves, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Triangle swap', opts.seen, function (ctx) {
      moves = moves || [];
      if (moves.length !== 3) return { ok: false, message: 'A triangle swap takes three devices.' };
      var ds = moves.map(function (m) { return Actions.device(ctx, m.serial); });
      var serials = ds.map(function (d) { return d.serial; });
      if (serials[0] === serials[1] || serials[1] === serials[2] || serials[0] === serials[2]) return { ok: false, message: 'Pick three different devices.' };
      var now = ds.map(function (d) { return d.person; }).sort().join('|');
      var next = moves.map(function (m) { return String(m.person || '').toLowerCase(); });
      if (ds.some(function (d) { return d.role !== 'assigned' || !d.person; }) || next.slice().sort().join('|') !== now) {
        return { ok: false, message: 'These three devices no longer belong to the same three people. Run Audit again.' };
      }
      if (ds.some(function (d, i) { return d.person === next[i]; })) return { ok: false, message: 'Each device must go to someone else.' };
      return ds.map(function (d, i) { return { before: d, after: Object.assign(Actions.copy(d), { person: next[i] }) }; });
    });
  },

  // Simple swap: two devices trade users (T09 round 15).
  swap: function (tech, serialA, serialB, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Swap', opts.seen, function (ctx) {
      var a = Actions.device(ctx, serialA);
      var b = Actions.device(ctx, serialB);
      if (a.serial === b.serial) return { ok: false, message: 'Pick two different devices.' };
      if (!a.person && !b.person) return { ok: false, message: 'Neither device has a user, so there is nothing to swap.' };
      function give(d, email) {
        return Object.assign(Actions.copy(d), { person: email, role: email ? 'assigned' : 'spare', number: email ? '' : d.number });
      }
      return [{ before: a, after: give(a, b.person) }, { before: b, after: give(b, a.person) }];
    });
  },

  // Swap out (T09 round 32): the user gets another device; their old one
  // becomes a spare. opts.trade: the new device's user takes the old one.
  swapOut: function (tech, email, oldSerial, newSerial, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Swap out', opts.seen, function (ctx) {
      var p = Actions.requirePerson(ctx, email);
      var old = Actions.device(ctx, oldSerial);
      var neu = Actions.device(ctx, newSerial);
      if (old.serial === neu.serial) return { ok: false, message: 'Pick a different device.' };
      if (old.person !== p.email) return { ok: false, message: old.serial + ' is not assigned to that user any more.' };
      var other = neu.person;
      var oldAfter = Object.assign(Actions.copy(old), { person: '', role: 'spare' });
      if (opts.trade && other) Object.assign(oldAfter, { person: other, role: 'assigned' });
      return [
        { before: neu, after: Object.assign(Actions.copy(neu), { person: p.email, role: 'assigned', number: '' }) },
        { before: old, after: oldAfter }
      ];
    });
  },

  // Number… (T09 round 15). A number another device at the school holds is a
  // number move only with opts.move; otherwise the page is told who holds it.
  setNumber: function (tech, serial, typed, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Number', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var n = Plan.normaliseNumber(d.role, typed);
      if (n && !Plan.validNumber(n)) return { ok: false, message: 'A number is letters, digits and dashes, 12 at most.' };
      var holder = n && ctx.devices.filter(function (o) { return o.serial !== d.serial && o.school === d.school && o.number === n; })[0];
      if (holder && !opts.move) return { ok: false, taken: { number: n, serial: holder.serial } };
      var out = [{ before: d, after: Object.assign(Actions.copy(d), { number: n }) }];
      if (holder) out.push({ before: holder, after: Object.assign(Actions.copy(holder), { number: '' }) });
      return out;
    });
  },

  // The role part of a change, shared by Change role and Fill in (T46): `after` is the record
  // being built. Returns a refusal, or null when `after` now carries the role (and its number).
  applyRole_: function (ctx, d, after, role, typed) {
    if (role === 'assigned' && !d.person) return { ok: false, message: 'Assign a user to make it an assigned device.' };
    after.role = role;
    if (role !== 'assigned') after.person = '';
    if (!Plan.numbered(role)) after.number = '';
    else {
      var n = Plan.normaliseNumber(role, typed) || Plan.nextFreeNumber(role, after.school, ctx.devices);
      if (n && !Plan.validNumber(n)) return { ok: false, message: 'A number is letters, digits and dashes, 12 at most.' };
      var holder = n && ctx.devices.filter(function (o) { return o.serial !== d.serial && o.school === after.school && o.number === n; })[0];
      if (holder) return { ok: false, taken: { number: n, serial: holder.serial } };
      after.number = n;
    }
    return null;
  },

  // A new role. A role other than "assigned" has no user; a numbered role
  // gets the typed number or the next free one. A role (or a desktop) that
  // needs a room is refused until the record has one: opts.room supplies it (T46).
  setRole: function (tech, serial, role, typed, opts) {
    opts = opts || {};
    role = String(role || '').trim().toLowerCase();
    if (!role) throw Debug.userError('Pick a role.');
    if (!Plan.isRole(role)) throw Debug.userError('Unknown device role.');
    return Actions.run(tech, 'Change role', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var after = Actions.copy(d);
      var refused = Actions.applyRole_(ctx, d, after, role, typed);
      if (refused) return refused;
      if (Core.cleanRoom(opts.room)) after.room = Core.cleanRoom(opts.room);
      var why = !after.room && Actions.roomWhy(ctx, after);
      if (why) return Actions.needRoom(why);
      return [{ before: d, after: after }];
    });
  },

  // Fill in what a device is missing (T46): school, role and room together, one transaction.
  // Only the fields given are touched; the result must have a school, a role and, where
  // one is needed, a room.
  fill: function (tech, serial, fields, opts) {
    opts = opts || {};
    fields = fields || {};
    Object.keys(fields).forEach(function (f) { if (['school', 'role', 'room'].indexOf(f) < 0) throw Debug.userError('That field cannot be filled in here.'); });
    if ('school' in fields && Core.SCHOOLS.indexOf(String(fields.school)) < 0) throw Debug.userError('Pick a school.');
    var role = 'role' in fields ? String(fields.role || '').trim().toLowerCase() : null;
    if (role !== null && !role) throw Debug.userError('Pick a role.');
    if (role !== null && !Plan.isRole(role)) throw Debug.userError('Unknown device role.');
    return Actions.run(tech, 'Fill in device', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var after = Actions.copy(d);
      if ('school' in fields) after.school = String(fields.school);
      if (role !== null) {
        var refused = Actions.applyRole_(ctx, d, after, role, opts.number);
        if (refused) return refused;
      }
      if (Core.cleanRoom(fields.room)) after.room = Core.cleanRoom(fields.room);
      if (!after.school) return { ok: false, message: 'Pick a school.' };
      if (!after.role) return { ok: false, message: 'Pick a role.' };
      var why = !after.room && Actions.roomWhy(ctx, after);
      if (why) return Actions.needRoom(why);
      return [{ before: d, after: after }];
    });
  },

  // Room, device notes, warranty end, school, model.
  edit: function (tech, serial, fields, opts) {
    opts = opts || {};
    fields = fields || {};
    var allowed = { room: 60, notes: 5000, warrantyEnd: 10, school: 3, model: 80, mac: 20 };
    if ('mac' in fields) {
      if (String(fields.mac).trim() && !Actions.mac(fields.mac)) throw Debug.userError('A MAC is 12 hex digits, like 00:1a:2b:3c:4d:5e.');
      fields.mac = Actions.mac(fields.mac);
    }
    if ('school' in fields && Core.SCHOOLS.indexOf(String(fields.school)) < 0) throw Debug.userError('Pick a school.');
    Object.keys(fields || {}).forEach(function (f) {
      if (!(f in allowed)) throw Debug.userError('That field cannot be edited here.');
      if (String(fields[f]).length > allowed[f]) throw Debug.userError('That value is too long.');
    });
    if (fields.warrantyEnd && !/^\d{4}-\d\d-\d\d$/.test(fields.warrantyEnd)) throw Debug.userError('Warranty end is a date like 2027-06-30.');
    var only = Object.keys(fields || {});
    var action = only.length === 1 ? { room: 'Edit room', notes: 'Edit device notes', warrantyEnd: 'Edit warranty end', school: 'Move school', model: 'Edit model', mac: 'Edit MAC' }[only[0]] : 'Edit device';
    return Actions.run(tech, action, opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var after = Actions.copy(d);
      only.forEach(function (f) { after[f] = f === 'room' ? Core.cleanRoom(fields[f]) : String(fields[f]); });
      // A kiosk, a piece of equipment and a desktop keep a room (T46).
      var why = 'room' in fields && !after.room && Actions.roomWhy(ctx, after);
      if (why) return Actions.needRoom(why);
      return [{ before: d, after: after }];
    });
  },

  // Deleting a device (CONTEXT.md): out of inventory, into Deleted_Devices, and
  // deprovisioned in GAdmin. Broken or e-waste under warranty warns first.
  remove: function (tech, serial, reason, opts) {
    opts = opts || {};
    var why = String(reason || '').trim();
    var kind = why.split(':')[0].trim().toLowerCase();
    if (Actions.REASONS.indexOf(kind) < 0) throw Debug.userError('Pick a reason: lost, broken, e-waste or other.');
    return Actions.run(tech, 'Delete', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var today = now_().toISOString().slice(0, 10);
      if (!opts.warrantyOk && d.warrantyEnd && d.warrantyEnd >= today && (kind === 'broken' || kind === 'e-waste')) {
        return { ok: false, warranty: d.warrantyEnd };
      }
      return [{ before: d, after: null, reason: why.slice(0, 200), lastKnown: Actions.lastKnown(d.serial) }];
    });
  },

  undelete: function (tech, serial, opts) {
    opts = opts || {};
    serial = Actions.serial(serial);
    return Actions.run(tech, 'Undelete', opts.seen, function (ctx) {
      if (ctx.bySerial[serial]) return { ok: false, message: serial + ' is already in inventory.' };
      var rows = Store.read('Deleted_Devices').filter(function (a) { return a.serial === serial; });
      var a = rows[rows.length - 1];
      if (!a) return { ok: false, message: 'No deleted device with serial ' + serial + '.' };
      var rec = {};
      Schema.tabs.Devices.forEach(function (h) { var k = Schema.key(h); rec[k] = a[k]; });
      return [{ before: null, after: rec, deleted: a }];
    });
  },

  // A device typed in by hand (T12): serial, school, role and model at least.
  add: function (tech, rec) {
    rec = rec || {};
    var serial = Actions.serial(rec.serial);
    if (!/^[A-Z0-9-]{4,30}$/.test(serial)) throw Debug.userError('A serial is 4 to 30 letters, digits or dashes.');
    if (Core.SCHOOLS.indexOf(rec.school) < 0) throw Debug.userError('Pick a school.');
    var role = String(rec.role || '').toLowerCase();
    if (!Plan.isRole(role) || role === 'assigned') throw Debug.userError('Pick a role (assign a user afterwards).');
    var room = Core.cleanRoom(rec.room);
    return Actions.run(tech, 'Add device', null, function (ctx) {
      if (ctx.bySerial[serial]) return { ok: false, message: serial + ' is already in inventory.' };
      if (Store.read('Deleted_Devices').some(function (a) { return a.serial === serial; })) {
        return { ok: false, deleted: serial, message: serial + ' was deleted before: undelete it instead.' };
      }
      var n = Plan.numbered(role) ? (Plan.normaliseNumber(role, rec.number) || Plan.nextFreeNumber(role, rec.school, ctx.devices)) : '';
      var holder = n && ctx.devices.filter(function (o) { return o.school === rec.school && o.number === n; })[0];
      if (holder) return { ok: false, taken: { number: n, serial: holder.serial } };
      var why = !room && Actions.roomWhy(ctx, { serial: serial, role: role });
      if (why) return Actions.needRoom(why);
      return [{ before: null, after: {
        serial: serial, school: rec.school, role: role, number: n, person: '', room: room,
        model: String(rec.model || '').slice(0, 80), notes: String(rec.notes || '').slice(0, 5000),
        warrantyEnd: /^\d{4}-\d\d-\d\d$/.test(rec.warrantyEnd || '') ? rec.warrantyEnd : '', mac: Actions.mac(rec.mac), updated: ''
      } }];
    });
  },

  // Repairs (T35, the demo's way): the device stays assigned while in repair;
  // its Repair value holds the due date, the IIQ ticket number (only stored),
  // the loaner and the problem. A free repair loaner at the same school can go
  // to the user; it carries a Lent value and keeps its role and OU. Both are
  // record fields, so they are logged, get a GAdmin notes history line and
  // undo like any change.
  repairText: function (r) {
    return 'due ' + r.due + (r.ticket ? '; ticket ' + r.ticket : '') + (r.loaner ? '; loaner ' + r.loaner : '') + '; problem: ' + r.problem;
  },
  parseRepair: function (s) {
    var m = /^due (\d{4}-\d\d-\d\d)(?:; ticket ([^;]+))?(?:; loaner ([A-Z0-9-]+))?; problem: ([\s\S]*)$/.exec(String(s || ''));
    return m ? { due: m[1], ticket: m[2] || '', loaner: m[3] || '', problem: m[4] } : null;
  },
  parseLent: function (s) {
    var m = /^to (\S+); for ([A-Z0-9-]+); due (\d{4}-\d\d-\d\d)$/.exec(String(s || ''));
    return m ? { to: m[1], forSerial: m[2], due: m[3] } : null;
  },

  sendForRepair: function (tech, serial, o) {
    o = o || {};
    var problem = String(o.problem || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!problem) throw Debug.userError('Say what is wrong.');
    var ticket = String(o.ticket || '').replace(/[^0-9A-Za-z-]/g, '').slice(0, 20);
    var due = /^\d{4}-\d\d-\d\d$/.test(o.due || '') ? o.due : new Date(now_().getTime() + 14 * 86400000).toISOString().slice(0, 10);
    return Actions.run(tech, 'Send for repair', o.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      if (d.repair) return { ok: false, message: d.serial + ' is already in repair.' };
      if (d.lent) return { ok: false, message: d.serial + ' is a repair loaner that is out; bring it back first.' };
      var changes = [];
      var loaner = null;
      if (o.loaner) {
        if (!d.person) return { ok: false, message: 'Only a device with a user gets a repair loaner.' };
        loaner = Actions.device(ctx, o.loaner);
        if (loaner.role !== 'repair loaner' || loaner.school !== d.school || loaner.lent || loaner.repair) {
          return { ok: false, message: loaner.serial + ' is not a free repair loaner at ' + d.school + '.' };
        }
        changes.push({ before: loaner, after: Object.assign(Actions.copy(loaner), { lent: 'to ' + d.person + '; for ' + d.serial + '; due ' + due }) });
      }
      changes.unshift({ before: d, after: Object.assign(Actions.copy(d), {
        repair: Actions.repairText({ due: due, ticket: ticket, loaner: loaner ? loaner.serial : '', problem: problem }) }) });
      return changes;
    });
  },

  backFromRepair: function (tech, serial, opts) {
    return Actions.run(tech, 'Back from repair', (opts || {}).seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      if (!d.repair) return { ok: false, message: d.serial + ' is not in repair.' };
      var r = Actions.parseRepair(d.repair);
      var changes = [{ before: d, after: Object.assign(Actions.copy(d), { repair: '' }) }];
      var l = r && r.loaner && ctx.bySerial[r.loaner];
      if (l && l.lent) changes.push({ before: l, after: Object.assign(Actions.copy(l), { lent: '' }) });
      return changes;
    });
  },

  // Back from repair, not fixable (T35 point 4): the device is deleted
  // (broken) and its repair loaner, if one is out with the user, becomes the
  // user's own device. One transaction, so one Undo reverses both.
  notFixable: function (tech, serial, opts) {
    return Actions.run(tech, 'Not fixable', (opts || {}).seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      if (!d.repair) return { ok: false, message: d.serial + ' is not in repair.' };
      var r = Actions.parseRepair(d.repair) || {};
      var changes = [{ before: d, after: null, reason: 'broken: not fixable' + (r.problem ? ' (' + r.problem.slice(0, 80) + ')' : '') }];
      var l = r.loaner && ctx.bySerial[r.loaner];
      if (l && l.lent) {
        changes.push({ before: l, after: Object.assign(Actions.copy(l), d.person
          ? { lent: '', person: d.person, role: 'assigned', number: '' } : { lent: '' }) });
      }
      return changes;
    });
  },

  // Writes the record's values to GAdmin for one device, changing nothing in
  // the record: the Audit fix for a wrong OU or a hand-edited annotation.
  // Only the fields that differ are written, so a device that already
  // matches is left alone (T05).
  resync: function (tech, serial, opts) {
    serial = Actions.serial(serial);
    var ctx = Actions.context();
    var stale = Actions.stale(ctx, opts && opts.seen);
    if (stale) return { ok: false, stale: stale };
    var d = Actions.device(ctx, serial);
    var tx = Store.tx(tech.email, 'Write record to Google Admin');
    var r = Actions.syncGAdmin(tech, tx, { before: d, after: d, fields: [], resync: true }, ctx.people);
    if (r.gadmin === 'same') return { ok: true, txId: null, devices: [r], message: 'Google Admin already matches the record.' };
    if (r.gadmin === 'none') return { ok: false, message: serial + ' is not in Google Admin.' };
    return Actions.report(tx, [r]);
  },

  // Register "bulk-annotate": the record's fields written to Google Admin for up
  // to 100 devices, one transaction. Devices already matching are skipped.
  resyncMany: function (tech, serials, opts) {
    var list = [];
    (serials || []).forEach(function (s) { s = Actions.serial(s); if (s && list.indexOf(s) < 0) list.push(s); });
    if (!list.length) return { ok: false, message: 'No devices.' };
    if (list.length > 100) throw Debug.userError('At most 100 devices at a time.');
    var ctx = Actions.context();
    var stale = Actions.stale(ctx, opts && opts.seen);
    if (stale) return { ok: false, stale: stale };
    var tx = Store.tx(tech.email, 'Write records to Google Admin');
    var results = list.filter(function (s) { return ctx.bySerial[s]; }).map(function (s) {
      var d = ctx.bySerial[s];
      return Actions.syncGAdmin(tech, tx, { before: d, after: d, fields: [], resync: true }, ctx.people);
    });
    var done = results.filter(function (r) { return r.gadmin !== 'same' && r.gadmin !== 'none'; });
    if (!done.length) return { ok: true, txId: null, devices: results, message: 'Google Admin already matches the record.' };
    return Actions.report(tx, done);
  },

  // --- seen on the shelf (T12 "verify") ----------------------------------------
  // Records that a tech saw devices, without changing them: one Log entry per
  // device (system "Seen"), one transaction. Undo leaves it alone (it changed nothing).
  markSeen: function (tech, serials, note) {
    var list = [];
    (serials || []).forEach(function (s) { s = Actions.serial(s); if (s && list.indexOf(s) < 0) list.push(s); });
    if (!list.length) return { ok: false, message: 'Scan or type at least one serial.' };
    if (list.length > 300) throw Debug.userError('At most 300 serials at a time.');
    var devices = Views.byKey(Store.read('Devices'), 'serial');
    var known = list.filter(function (s) { return devices[s]; });
    var unknown = list.filter(function (s) { return !devices[s]; });
    if (!known.length) return { ok: false, unknown: unknown, message: 'None of those serials is in inventory.' };
    note = String(note || '').trim().slice(0, 200);
    var day = now_().toISOString().slice(0, 10);
    var tx = Store.tx(tech.email, 'Seen on the shelf');
    known.forEach(function (s) {
      tx.log({ serial: s, person: devices[s].person || '', system: 'Seen', field: 'seen', old: '', 'new': day + (note ? '; ' + note : '') });
    });
    Store.withLock(function () { Store.commit(tx); });
    return { ok: true, txId: tx.id, marked: known.length, unknown: unknown,
      message: known.length + ' marked seen' + (unknown.length ? '; not in inventory: ' + unknown.join(', ') : '') + '.' };
  },

  // --- undo (T15) -------------------------------------------------------------

  undoContext: function (txId, onlySerial) {
    var txNums = Store.findLogRows(['txId'], function (o) { return o.txId === txId; });
    if (!txNums.length) throw Debug.userError('No transaction ' + String(txId).slice(0, 40) + ' in the Log.');
    var txRows = Store.readLogRows(txNums);
    // What came after it matters only for the devices it touched, and only their Record rows.
    var touched = {};
    txRows.forEach(function (r) { if (r.serial) touched[r.serial] = true; });
    var laterRows = Store.readLogRows(Store.findLogRows(['serial', 'system'], function (o) {
      return o.system === 'Record' && touched[o.serial] === true;
    }, txNums[txNums.length - 1] + 1)).filter(function (r) { return r.txId !== txId; });
    var ctx = Actions.context();
    var current = {};
    var archive = Store.read('Deleted_Devices');
    txRows.forEach(function (r) {
      if (!r.serial || current[r.serial]) return;
      if (ctx.bySerial[r.serial]) current[r.serial] = ctx.bySerial[r.serial];
      else {
        var a = archive.filter(function (x) { return x.serial === r.serial; });
        if (a.length) current[r.serial] = { deleted: true, record: a[a.length - 1] };
      }
    });
    var plan = Plan.undoPlan(txRows, laterRows, current, ctx.devices, onlySerial ? Actions.serial(onlySerial) : '');
    return { txRows: txRows, plan: plan, ctx: ctx, current: current };
  },

  // What an undo would do, for the page to show before it asks (T09 round 4).
  undoPreview: function (txId, onlySerial) {
    var u = Actions.undoContext(String(txId), onlySerial);
    var first = u.txRows[0];
    return {
      txId: first.txId, action: first.action, when: first.when, tech: first.tech,
      devices: u.plan.devices, knockOns: u.plan.knockOns,
      gadminOnly: u.plan.devices.length === 0,
      writesOn: Actions.writesOn()
    };
  },

  // Undo a transaction (or one device's part). It skips fields changed since,
  // and is a transaction of its own. GAdmin follows the record back.
  undo: function (tech, txId, onlySerial, opts) {
    opts = opts || {};
    txId = String(txId);
    var also = (opts.alsoUnassign || []).map(Actions.serial);
    var firstRow = Store.findLogRows(['txId'], function (o) { return o.txId === txId; })[0];
    var first = firstRow ? Store.readLogRows([firstRow])[0] : null;
    if (!first) throw Debug.userError('No transaction ' + txId.slice(0, 40) + ' in the Log.');
    return Actions.run(tech, 'Undo ' + first.action.replace(/^Undo /, ''), null, function () {
      var u = Actions.undoContext(txId, onlySerial);
      var out = [];
      u.plan.devices.forEach(function (item) {
        var cur = u.current[item.serial];
        if (item.inventory === 'restore') {
          var a = cur.record;
          var rec = {};
          Schema.tabs.Devices.forEach(function (h) { var k = Schema.key(h); rec[k] = a[k]; });
          item.back.forEach(function (b) { rec[b.field] = b.to; });
          out.push({ before: null, after: rec, deleted: a });
        } else if (item.inventory === 'delete') {
          // Undoing an Undelete deletes it again as it was: the Log entry of the undelete carries when, why, by whom.
          var inv = u.txRows.filter(function (r) { return r.serial === item.serial && r.field === 'inventory'; })[0];
          var was = inv && Actions.parseDeleted(inv.old);
          if (was) out.push({ before: cur, after: null, reason: was.reason, was: was });
          else out.push({ before: cur, after: null, reason: 'other: undo of an add' });
        } else if (item.back.length) {
          var after = Actions.copy(cur);
          item.back.forEach(function (b) { after[b.field] = b.to; });
          out.push({ before: cur, after: after });
        }
      });
      also.forEach(function (serial) {
        var ok = u.plan.knockOns.some(function (k) { return k.serial === serial; });
        var d = u.ctx.bySerial[serial];
        if (!ok || !d) return;
        out.push({ before: d, after: Object.assign(Actions.copy(d), { person: '', role: d.role === 'assigned' ? 'spare' : d.role }) });
      });
      if (!out.length) return { ok: false, message: 'Nothing to undo: every field has changed since.' };
      return out;
    });
  },

  // --- Google Admin writes switch (T37) ---------------------------------------

  setWrites: function (tech, on, why) {
    var w = on ? { on: true } : {
      on: false, why: String(why || '').trim().slice(0, 300), by: tech.email, when: now_().toISOString()
    };
    if (!on && !w.why) throw Debug.userError('Say why writes are being turned off.');
    var was = Actions.writes();
    Settings.set('GADMIN_WRITES', JSON.stringify(w));
    var tx = Store.tx(tech.email, on ? 'Google Admin writes on' : 'Google Admin writes off');
    tx.log({ system: 'Setting', field: 'gadminWrites', old: was.on ? 'on' : 'off', 'new': on ? 'on' : 'off: ' + w.why });
    Store.withLock(function () { Store.commit(tx); });
    return Actions.writes();
  },

  // Turning writes back on: bring every waiting device's GAdmin copy in line
  // with its record now. Stops inside the time budget; the rest keep waiting.
  catchUp: function (tech) {
    if (!Actions.writesOn()) throw Debug.userError('Turn Google Admin writes on first.');
    var t0 = now_().getTime();
    var waiting = Store.read('Waiting');
    if (!waiting.length) return { ok: true, done: 0, left: 0, message: 'Nothing waits.' };
    var tx = Store.tx(tech.email, 'Google Admin catch-up');
    var ctx = Actions.context();
    var results = [];
    var finished = {};
    for (var i = 0; i < waiting.length; i++) {
      if (now_().getTime() - t0 > 4 * 60 * 1000) break;
      var serial = waiting[i].serial;
      var d = ctx.bySerial[serial];
      var change;
      if (d) change = { before: d, after: d, fields: [{ field: 'catch-up', old: '', 'new': '' }] };
      else {
        var a = Store.read('Deleted_Devices').filter(function (x) { return x.serial === serial; }).pop();
        change = a ? { before: a, after: null, fields: [] } : null;
      }
      if (change) results.push(Actions.syncGAdmin(tech, tx, change, ctx.people));
      finished[serial] = true;
    }
    Store.withLock(function () { Store.deleteWhere('Waiting', function (w) { return finished[w.serial]; }); });
    var left = Store.read('Waiting').length;
    var rep = Actions.report(tx, results);
    rep.done = Object.keys(finished).length;
    rep.left = left;
    return rep;
  }
};
