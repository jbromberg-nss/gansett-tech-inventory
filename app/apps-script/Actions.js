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
      suspended: row.suspended === 'yes', orgUnit: row.orgUnit || '',
      manual: Core.isManual(row) // T85, rule 96: a person added by hand has no Google account, OU or IIQ record
    };
  },

  serial: function (s) { return String(s == null ? '' : s).trim().toUpperCase(); },
  email: function (s) { return String(s == null ? '' : s).trim().toLowerCase(); },
  // aa:bb:cc:dd:ee:ff, or '' when it is not a MAC.
  mac: function (s) {
    var hex = String(s == null ? '' : s).toLowerCase().replace(/[^0-9a-f]/g, '');
    return hex.length === 12 ? hex.match(/../g).join(':') : '';
  },

  /**
   * A device's Name as it is stored (T63): one line, no control characters, no runs of spaces, at most NAME_MAX
   * characters. Typed by a technician or offered from Meraki's client record; a person may be named inside it (a
   * phone called "Max's iPhone"), so it is scrubbed like every other free text in the AI-safe exports.
   * @param {*} s what was typed or read
   * @return {string}
   */
  name: function (s) {
    return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, Actions.NAME_MAX);
  },
  NAME_MAX: 80,

  // A device in inventory, or a refusal. A deleted device is never changed (ADR-0005 rule 8):
  // no path gives it a user, a room or a number, so every action that takes a serial asks here
  // and the message says it is deleted. (Undelete does not come through here.)
  device: function (ctx, serial) {
    var s = Actions.serial(serial);
    var d = ctx.bySerial[s];
    if (!d) {
      if (Actions.isDeleted(ctx, s)) throw Debug.userError(Actions.deletedMessage(s));
      throw Debug.userError('No device with that serial in inventory.'); // never the serial itself: it may be a name that was typed (a thrown message reaches the execution log)
    }
    return d;
  },

  // Deleted_Devices by serial, read once per context (only when a serial is not in inventory).
  deletedSerials: function (ctx) {
    if (!ctx.deletedBySerial) ctx.deletedBySerial = Views.byKey(Store.read('Deleted_Devices'), 'serial');
    return ctx.deletedBySerial;
  },
  isDeleted: function (ctx, serial) { return !!Actions.deletedSerials(ctx)[Actions.serial(serial)]; },
  deletedMessage: function (serial) {
    return Actions.serial(serial) + ' is deleted, so it cannot be changed. Undelete it first.';
  },

  // The device's PDQ_Copy row, read once per context (T46: a desktop is a PDQ chassis).
  pdqRow: function (ctx, serial) {
    if (!ctx.pdqBySerial) ctx.pdqBySerial = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    return ctx.pdqBySerial[serial] || null;
  },

  // 'chromebook' when the nightly Google Admin copy lists the device, 'windows' when only the PDQ copy does,
  // otherwise 'unknown' (T57: which OU line, if any, a change to it earns). Read once per context.
  deviceKind: function (ctx, serial) {
    if (!ctx.kinds) {
      ctx.kinds = {};
      Store.read('PDQ_Copy').forEach(function (w) { ctx.kinds[w.serial] = 'windows'; });
      Store.read('GAdmin_Copy').forEach(function (c) { ctx.kinds[c.serial] = 'chromebook'; });
    }
    return ctx.kinds[serial] || 'unknown';
  },

  // The OU line for one device's change as it is made (T57): Google Admin's own answer says Chromebook;
  // a device it does not know is Windows only when PDQ lists it. null when nothing needs saying.
  ouLine: function (change, live, person) {
    if (!change.after || change.resync) return null;
    if (live) return Plan.ouNote(change.before, change.after, 'chromebook') || Plan.staffOuNote(change.after, person, live.orgUnitPath);
    var note = Plan.ouNote(change.before, change.after, 'windows');
    if (!note) return null;
    return Store.read('PDQ_Copy').some(function (w) { return w.serial === change.after.serial; }) ? note : null;
  },

  // Result lines for the OU notes of many devices, one line for each kind of note:
  // "OU not moved: no spare OU set for NPS (3 devices: FX1, FX2, FX3)."
  // items: [{ serial, note: { kind, role, school, text } }]
  ouLines: function (items) {
    var order = [], by = {};
    items.forEach(function (it) {
      if (!it.note) return;
      var k = it.note.text;
      if (!by[k]) { by[k] = { note: it.note, serials: [] }; order.push(k); }
      by[k].serials.push(it.serial);
    });
    return order.map(function (k) {
      var g = by[k], n = g.serials.length;
      var names = g.serials.slice(0, 5).join(', ') + (n > 5 ? ' and ' + (n - 5) + ' more' : '');
      if (n === 1) return g.note.text + '.';
      if (g.note.kind === 'ad') return 'Move these ' + n + ' devices\' Active Directory OUs by hand: ' + g.note.role + ' at ' + g.note.school + ' (' + names + ').';
      return g.note.text + ' (' + n + ' devices: ' + names + ').';
    });
  },

  // Why this device needs a room ('kiosk', 'equipment', 'desktop') or '' (T46).
  roomWhy: function (ctx, d) {
    return Core.roomWhy(d, null) || Core.roomWhy(d, Actions.pdqRow(ctx, d.serial));
  },

  needRoom: function (why) {
    return { ok: false, needRoom: true, why: why, message: 'Type the room. A ' + why + ' needs one.' };
  },

  // A typed room on an assigned device is refused (owner decision 2026-12-28): an assigned device has no room, a desktop too.
  noRoom: function () {
    return { ok: false, noRoom: true, message: Core.NO_ROOM_ASSIGNED + ' Nothing was written.' };
  },

  copy: function (d) {
    var o = {};
    Object.keys(d).forEach(function (k) { if (k !== '_row') o[k] = d[k]; });
    return o;
  },

  // A device the technician acted on changed since they looked: the page sends
  // each device's Updated stamp as it saw it. The serials that changed come from the records in memory, so this is
  // cheap enough for inside the lock; who changed them (staleWho) reads the Log, so it comes after the lock is let go (H4).
  staleSerials: function (ctx, seen) {
    var out = [];
    Object.keys(seen || {}).forEach(function (serial) {
      var d = ctx.bySerial[Actions.serial(serial)];
      if (d && String(seen[serial]) !== d.updated) out.push(d.serial);
    });
    return out;
  },

  WHO_ROWS: 40, // staleWho reads this many of a device's newest rows first
  // The newest Record entry of each of these devices: find the rows (the index's, or two columns of the Log), then read just those.
  staleWho: function (serials) {
    var bySerial = {};
    if (serials.length > LogIndex.FEW) { // too many devices for their rows to be the shorter way: the scan of two columns
      var want = {}, lastRow = {};
      serials.forEach(function (s) { want[s] = true; });
      Store.findLogRows(['serial', 'system'], function (o, row) {
        if (o.system === 'Record' && want[o.serial]) lastRow[o.serial] = row;
        return false;
      });
      Store.readLogRows(Object.keys(lastRow).map(function (s) { return lastRow[s]; })).forEach(function (r) { bySerial[r.serial] = r; });
    } else {
      // Each device's newest rows first (a Record row is nearly always among them), the older ones only for a device that has none there.
      var older = {};
      serials.forEach(function (s) {
        var rows = Store.logRowsOf('serial', [s]);
        older[s] = rows.slice(0, -Actions.WHO_ROWS);
        Store.readLogRows(rows.slice(-Actions.WHO_ROWS)).forEach(function (r) { if (r.system === 'Record') bySerial[s] = r; });
      });
      serials.forEach(function (s) {
        if (!bySerial[s]) Store.readLogRows(older[s]).forEach(function (r) { if (r.system === 'Record') bySerial[s] = r; });
      });
    }
    return serials.map(function (serial) {
      var last = bySerial[serial] || null;
      return { serial: serial, by: last ? last.tech : '', when: last ? last.when : '', action: last ? last.action : '' };
    });
  },

  // staleSerials and staleWho together, for a caller that holds no lock: null when nothing changed.
  stale: function (ctx, seen) {
    var out = Actions.staleSerials(ctx, seen);
    return out.length ? Actions.staleWho(out) : null;
  },

  // --- deleted devices (T47) ---------------------------------------------------------

  // What Google Admin and PDQ last said about a device, from the nightly copies, as one line of
  // text. Saved on the Deleted_Devices row at the moment of deletion (the copies drop it within
  // a day). Empty when neither system listed it. ctx (optional) keeps the two copies read once
  // for a whole transaction (a bulk delete asks for hundreds).
  lastKnown: function (serial, ctx) {
    function pairs(list) { return list.filter(function (x) { return x[1]; }).map(function (x) { return x[0] + ' ' + x[1]; }).join('; '); }
    var holder = ctx || {};
    if (!holder.gcopyBySerial) holder.gcopyBySerial = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    if (!holder.wcopyBySerial) holder.wcopyBySerial = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    var g = holder.gcopyBySerial[serial];
    var w = holder.wcopyBySerial[serial];
    var out = [];
    if (g) out.push('Google Admin: ' + pairs([['OU', g.orgUnit], ['status', g.status], ['last user', g.latestUser], ['last sync', localDay_(g.lastSync)],
      ['MAC', g.wifiMac || g.ethernetMac], ['model', g.model]]));
    if (w) out.push('PDQ: ' + pairs([['hostname', w.hostname], ['last user', w.lastUser], ['last seen', localDay_(w.lastSeen)],
      ['MAC', w.mac], ['model', w.model], ['chassis', w.chassis]]));
    return out.join(' | ').slice(0, 1000);
  },

  // --- deleted means unassigned and nowhere (T49, ADR-0005 rules 7-11) -------------------

  // The fields a deleted device never has: its user, room and loaner/station number. They are blanked on the
  // Deleted_Devices row, kept in the Log (one Record entry each) and in the first part of Last_Known ("Last had: ...").
  NOWHERE: ['person', 'room', 'number'],

  // The record as a deleted device keeps it: the same, with the NOWHERE fields empty.
  nowhere: function (rec) {
    var o = Actions.copy(rec);
    Actions.NOWHERE.forEach(function (f) { o[f] = ''; });
    return o;
  },

  // What the device had, as the first part of its Last_Known text: "Last had: user <email>;
  // room <room>; number <n>". '' when it had none of them. A room may not hold ; or |.
  lastHad: function (d) {
    var parts = [];
    if (d.person) parts.push('user ' + d.person);
    if (d.room) parts.push('room ' + String(d.room).replace(/[;|]+/g, ','));
    if (d.number) parts.push('number ' + d.number);
    return parts.length ? 'Last had: ' + parts.join('; ') : '';
  },

  // Last_Known as saved at deletion: what the device had, then what Google Admin and PDQ said.
  knownAtDelete: function (ctx, d) {
    return [Actions.lastHad(d), Actions.lastKnown(d.serial, ctx)].filter(String).join(' | ').slice(0, 1000);
  },

  // The Last_Known text without its "Last had" part: what Google Admin and PDQ last said.
  withoutHad: function (lastKnown) {
    var t = String(lastKnown || '');
    if (t.indexOf('Last had: ') !== 0) return t;
    var at = t.indexOf(' | ');
    return at < 0 ? '' : t.slice(at + 3);
  },

  // T73 (rule 68): the Last_Known text after the school its deleted-device rows were at is retired: a "Was at OLD (school
  // retired; its deleted devices moved to NEW)" part right after the "Last had" part (newest first when moved twice),
  // so the history still says where the device was. Cut to 1000 characters from the end.
  withSchoolNote: function (lastKnown, from, to) {
    var note = 'Was at ' + from + ' (school retired; its deleted devices moved to ' + to + ')';
    var t = String(lastKnown || ''), parts = t ? t.split(' | ') : [];
    var at = parts.length && parts[0].indexOf('Last had: ') === 0 ? 1 : 0;
    parts.splice(at, 0, note);
    return parts.join(' | ').slice(0, 1000);
  },

  // { person, room, number } from the "Last had" part of a Last_Known text, or null when the
  // device had none of them. History is the only place a deleted device's user is kept, so the
  // device page, Search and the person lookups all read it here.
  parseHad: function (lastKnown) {
    var first = String(lastKnown || '').split(' | ')[0];
    if (first.indexOf('Last had: ') !== 0) return null;
    var body = first.slice('Last had: '.length);
    var user = /(?:^|; )user ([^\s;]+)/.exec(body), room = /(?:^|; )room (.*?)(?=; number |$)/.exec(body), number = /(?:^|; )number ([^\s;]+)/.exec(body);
    return { person: user ? user[1] : '', room: room ? room[1] : '', number: number ? number[1] : '' };
  },

  // Rows already in Deleted_Devices from before T49 hold the user, room and number the device had. Once, each moves to history: a "Last had" part in front of Last_Known, and
  // one Record entry in the Log per field, all in one transaction named for whoever ran setup.
  // Touches only rows that still hold one of them, so a second run changes nothing. No row leaves.
  cleanDeleted: function (techEmail) {
    // A row with no school or an unknown one (edited by hand: rule 6) is left as it is, since the save would refuse it (and setup must not stop on it); the next Undelete says what to fix.
    var rows = Store.read('Deleted_Devices').filter(function (a) { return Actions.NOWHERE.some(function (f) { return a[f]; }) && !Plan.deviceFaults(a, Core.SCHOOLS).length; });
    if (!rows.length) return 0;
    var tx = Store.tx(techEmail, 'Clean deleted devices');
    rows.forEach(function (a) {
      var bare = Actions.nowhere(a);
      var had = Actions.lastHad(a);
      var known = String(a.lastKnown || '');
      // a row cleaned by hand before (a Last had part already there) keeps what it has
      bare.lastKnown = (known.indexOf('Last had: ') === 0 || !had ? known : [had, known].filter(String).join(' | ')).slice(0, 1000);
      tx.update('Deleted_Devices', a._row, bare);
      Plan.diff(a, bare).forEach(function (f) {
        tx.log({ serial: a.serial, person: a.person || '', system: 'Record', field: f.field, old: f.old, 'new': f['new'] });
      });
    });
    Store.withLock(function () { Store.commit(tx); });
    return rows.length;
  },

  // The record a deleted device comes back as, for Undelete and for Undo of a delete (ADR-0005
  // rule 9): at the school it had, a spare, with no user, room or number. Whatever the
  // Deleted_Devices row still holds (a row from before T49) is not brought back.
  // THE place a returning device gets its Spare role. T57 (role OUs) needs nothing more here: the queued write
  // works the school's Spare OU out of this record (role spare, school) when Google Admin lists the device
  // again, and says "OU not moved: …" when the school's Spare OU box is blank.
  asBareSpare: function (a) {
    var rec = {};
    Schema.tabs.Devices.forEach(function (h) { var k = Schema.key(h); rec[k] = a[k]; });
    rec.role = 'spare';
    Actions.NOWHERE.forEach(function (f) { rec[f] = ''; });
    return rec;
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
    var rows = Store.read('Deleted_Devices').filter(function (a) { return !a.deletedBy && a.txId && !Plan.deviceFaults(a, Core.SCHOOLS).length; }); // rule 6: a row edited by hand into no school is left as it is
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
  //   after null, unadd  the Undo of an Add: out of the record, no Deleted_Devices row, Google Admin left alone
  // or { ok: false, ... } to refuse without writing.
  // extra (optional): function(tx, ctx) called inside the lock with the transaction being built, to add rows of another tab and their Log
  // rows to it (Rooms.js: a list change and the devices it changes are one transaction, one Undo). Returns whether it added anything; a
  // transaction with no device change but an extra change is still saved.
  run: function (tech, action, seen, plan, extra) {
    var done = Store.withLock(function () {
      var ctx = Actions.context();
      var stale = Actions.staleSerials(ctx, seen);
      if (stale.length) return { staleSerials: stale }; // who changed them is looked up after the lock (H4)
      var changes = plan(ctx);
      if (changes && changes.ok === false) return { refused: changes };
      changes.forEach(function (c) { Actions.settle_(c, action); });
      // Rule 6, ahead of every question and before anything is written: the same check Store.commit makes of every row it saves.
      var faults = Store.deviceFaults(Actions.rowsOf_(changes));
      if (faults.length) return { refused: Actions.incompleteRefusal_(ctx, faults) };
      // Rule 91: asked first, the call stops here: no question is open, so the change may go ahead, and nothing was written.
      if (Actions.asking_) return { asked: { ok: true, ready: true, message: 'Nothing to ask: ready to save.' } };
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
        } else if (!c.after && c.unadd) {
          // The Undo of an Add: the device was never deleted, so it leaves the record with no Deleted_Devices row and nothing
          // is done in Google Admin (nothing is queued for it). The Log still says what it held when it went.
          tx.del('Devices', c.before._row);
          fields = [{ field: 'inventory', old: 'in', 'new': 'removed: ' + c.reason }].concat(Plan.diff(c.before, Actions.nowhere(c.before)));
        } else if (!c.after) {
          tx.del('Devices', c.before._row);
          // A re-delete by Undo carries the original date, deleter and last-known text (c.was).
          var was = c.was || {};
          // Rule 7: the row has no user, room or number; they go to the Log and to Last_Known.
          var bare = Actions.nowhere(c.before);
          tx.append('Deleted_Devices', Object.assign(bare, {
            deleted: was.deleted || stamp, reason: c.reason, txId: tx.id,
            deletedBy: was.deletedBy || tech.email,
            lastKnown: was.lastKnown == null ? (c.lastKnown == null ? Actions.knownAtDelete(ctx, c.before) : c.lastKnown) : was.lastKnown
          }));
          fields = [{ field: 'inventory', old: 'in', 'new': 'deleted: ' + c.reason }].concat(Plan.diff(c.before, bare), c.extraLog || []);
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
      var more = extra ? extra(tx, ctx) : false;
      if (!used.length && !more) return { tx: null, changes: [], ctx: ctx };
      var dropped = 0;
      if (changes.dropWaiting) {
        var touched = {};
        used.forEach(function (c) { touched[(c.after || c.before).serial] = true; });
        dropped = Actions.dropWaiting_(tx, changes.dropWaiting, touched);
        // A device whose original write never went out: its history line was never written either, so the Undo writes none (GAdminQueue.plan_).
        // One that was tried is not such a device: the write may have landed without an answer, so the Undo is written and the live read decides.
        used.forEach(function (c) { if (tx.droppedSerials && tx.droppedSerials[(c.after || c.before).serial] === 'unsent') c.unsent = true; });
      }
      // One path (ADR-0004): every change queues each device's Google Admin write inside this same commit, so the record, its Log and the
      // Waiting rows are saved together or not at all. A change to more devices than the District setting allows (T75, rule 71) is then
      // written by the timed job; a smaller one is written at once, below, under the same claim, when writes are on and need no approval.
      var inline = !GAdminQueue.isBig(used.length) && Actions.writesOn();
      // A plan may ask for no Google Admin half at all (an import with "Also write these to Google Admin" unticked): the record and the Log are saved
      // and nothing is queued; Audit lists where Google Admin differs and its batch fix writes those later, in steps.
      var queued = changes.noGoogle ? { results: used.map(function (c) { return { serial: (c.after || c.before).serial, gadmin: 'skipped' }; }), queued: 0, fresh: 0, waitRows: [] }
        : GAdminQueue.queue(tx, ctx, used, tech, { inline: inline });
      Store.commit(tx);
      return { tx: tx, changes: used, ctx: ctx, queued: queued, inline: inline, dropped: dropped };
    });
    if (done.staleSerials) return { ok: false, stale: Actions.staleWho(done.staleSerials) };
    if (done.refused) return done.refused;
    if (done.asked) return done.asked;
    if (!done.tx) return { ok: true, txId: null, devices: [], message: 'Nothing to change.' };
    var results = Actions.afterQueue_(done.tx, done.changes, done.ctx, done.queued, done.inline);
    var rep = Actions.report(done.tx, results);
    if (done.dropped) rep.message += ' ' + (done.dropped === 1 ? 'Its Google Admin write still waited: it was taken out of the queue.' : done.dropped + ' Google Admin writes still waited: they were taken out of the queue.');
    // Rule 65: a number that went past its school's range is said so every time (never a refusal). Undo restores what was there.
    var past = /^Undo/.test(action) ? [] : Actions.rangeLines_(done.changes);
    if (past.length) { rep.rangeLines = past; rep.message += ' ' + past.join(' '); }
    var cleared = done.changes.filter(function (c) { return c.roomCleared; });
    if (cleared.length) {
      rep.roomsCleared = cleared.map(function (c) { return { serial: (c.after || c.before).serial, room: c.roomCleared }; });
      rep.message += ' ' + (cleared.length <= 3 ? cleared.map(function (c) { return 'Room \u201c' + c.roomCleared + '\u201d was cleared on ' + (c.after || c.before).serial + '.'; }).join(' ')
        : cleared.length + ' devices lost their room.') + ' ' + Core.NO_ROOM_ASSIGNED;
    }
    // A plan that asked for no Google Admin half (an import with its tick off) says so last, after what the technician must read first.
    if (results.some(function (r) { return r.gadmin === 'skipped'; })) rep.message += ' Google Admin was not written, as chosen: nothing is queued for it. Audit lists where Google Admin differs from the record, and its batch fix writes those later, in steps.';
    return rep;
  },

  /**
   * After the commit that queued a change's Google Admin writes: writes the small ones at once (GAdminQueue.drainNow), or leaves the big ones to
   * the timed job, and answers each device as `report` reads it: { serial, gadmin: 'done'|'refused'|'unknown'|'waiting'|'none'|'same'|'kept',
   * ou, noted, held, queued, busy, deprovisioned, restored }.
   * @param {Object} tx @param {Object[]} changes as run takes them (null for a queue with none, such as Advance grades)
   * @param {Object} ctx Actions.context() at the commit @param {Object} q what GAdminQueue.queue gave
   * @param {boolean} inline whether to write at once (the claim, switch and approval were asked before the commit)
   * @return {Object[]} one answer for each device
   */
  afterQueue_: function (tx, changes, ctx, q, inline) {
    var waiting = q.results.filter(function (r) { return r.gadmin === 'waiting'; }).map(function (r) { return r.serial; });
    if (!inline || !waiting.length) {
      GAdminQueue.queued(q.queued, q.fresh);
      return q.results;
    }
    var by = {};
    (changes || []).forEach(function (c) { by[(c.after || c.before).serial] = c; });
    // The change is saved, with its Waiting rows and their Log rows. Nothing that goes wrong from here may turn the answer into an error:
    // a device that was not written stays in the queue, the queue starts itself, and the technician is told so (drainNow never throws).
    var sent = GAdminQueue.drainNow(waiting), stay = [];
    var results = q.results.map(function (r) {
      if (r.gadmin !== 'waiting') return r;
      var j = sent.jobs[r.serial], out = null;
      try { out = j && !j.deferred ? Actions.resultOf_(j, r, by[r.serial], ctx) : null; } catch (e) { out = null; }
      if (out) return out;
      stay.push(r.serial);
      return Object.assign({}, r, { busy: sent.busy || undefined, late: sent.failed || undefined });
    });
    if (stay.length) GAdminQueue.queued(stay.length, stay.length); // starts the timed job (and never throws)
    // A device written now that still has an earlier write parked (Google Admin keeps refusing it) says so: that one waits for a Retry.
    try {
      var parked = {};
      Store.read('Waiting').forEach(function (w) { if (GAdminQueue.rowParked_(w)) parked[w.serial] = true; });
      results.forEach(function (r) { if (parked[r.serial] && (r.gadmin === 'done' || r.gadmin === 'same')) r.parkedBehind = true; });
    } catch (e) { /* only an explanation */ }
    return results;
  },

  /** One device's answer from the drain's job for it (see afterQueue_); null when the job says it must stay in the queue. */
  resultOf_: function (j, r, change, ctx) {
    var out = { serial: j.serial };
    var person = change && change.after && change.after.person ? ctx.people[change.after.person] || null : null;
    if (j.kind === 'unread') { out.gadmin = 'unknown'; return out; }
    if (j.kind === 'gone' || j.kind === 'gone-from-google') { out.gadmin = 'none'; out.ou = change ? Actions.ouLine(change, null, person) : undefined; return out; }
    if (j.kind === 'none') {
      out.gadmin = 'none';
      if (j.cur && String(j.cur.status).toUpperCase() === 'DEPROVISIONED') { out.deprovisioned = true; out.restored = !!(change && change.deleted); }
      return out;
    }
    var ou = change && change.after ? Actions.ouLine(change, { orgUnitPath: j.cur ? j.cur.orgUnit : '' }, person) : null;
    if (j.kind === 'same') { out.gadmin = 'same'; if (ou) out.ou = ou; return out; }
    var rows = j.logs.filter(function (x) { return !x.quiet; }).map(function (x) { return x.result; });
    out.gadmin = rows.indexOf('unknown') >= 0 ? 'unknown' : rows.indexOf('refused') >= 0 ? 'refused' : 'done';
    if (ou) out.ou = ou;
    if (j.note) out.noted = true;
    return out;
  },

  // What a record has to be, whatever path made it, before it is saved (rules 6 and 88; the owner, 2026-12-28): "Deliberately a spare"
  // is about a spare, so a device that stops being one loses it and is asked again if it becomes one later; a device that ends up
  // assigned holds no room (a device with a user is where its user is), so the save blanks it and the Log says so with the rest of the change.
  // A device that is given to a person loses its room here, in the same transaction, with its Log line: c.roomCleared keeps what it was so the answer
  // says so (an Undo puts back what the Log says, so it does not report a clearing). Edit, Fill in, Add and the imports refuse a typed room instead.
  settle_: function (c, action) {
    if (!c.after || c.after === c.before) return;
    if (c.after.deliberateSpare && c.after.role !== 'spare') c.after.deliberateSpare = '';
    if (c.after.role === 'assigned' && c.after.room) {
      if (!/^Undo/.test(action || '') && (!c.before || c.before.role !== 'assigned' || c.before.person !== c.after.person)) c.roomCleared = c.after.room;
      c.after.room = '';
    }
  },

  // The rows a plan would write to the device tabs, shaped as Store.commit takes them, so Store.deviceFaults can ask about them
  // before anything is written: a device the change touches (also one whose record stays as it is, such as a resync that only writes Google
  // Admin: a device with no school is refused every change but its Fill in), a new or returning device, and the Deleted_Devices row of a delete.
  rowsOf_: function (changes) {
    var out = { updates: [], appends: [] };
    changes.forEach(function (c) {
      if (c.before && c.after) out.updates.push({ tab: 'Devices', row: c.before._row, record: c.after });
      else if (!c.after && c.unadd) return; // leaves the record, writes no row
      else if (!c.after) out.appends.push({ tab: 'Deleted_Devices', record: c.before });
      else out.appends.push({ tab: 'Devices', record: c.after });
    });
    return out;
  },

  // The refusal for a plan that would leave a device with no school or no role (rule 6). `needFill` names the first device that is in
  // inventory, so the page can open the same Fill in dialog the Audit's incomplete finding opens; a device that is not in inventory
  // (a row of Deleted_Devices damaged by hand) has no such dialog.
  incompleteRefusal_: function (ctx, faults) {
    var out = { ok: false, message: Plan.faultText(faults) };
    var first = faults.filter(function (f) { return ctx.bySerial[f.serial]; })[0];
    if (first) {
      var d = ctx.bySerial[first.serial], need = first.faults.map(function (x) { return x.field; });
      var room = !Core.cleanRoom(d.room) && Actions.roomWhy(ctx, d); // a kiosk, equipment or desktop is asked for its room in the same box (T46)
      if (room) need.push('room');
      out.needFill = { serial: first.serial, school: d.school, need: need, roomNeeded: !!room, text: Plan.faultText(faults, true) };
    }
    return out;
  },

  // --- a question comes before the wait (rule 91) ------------------------------------------------------------------

  // True while askFirst runs a change: Actions.run plans it, returns the first open question or refusal as it would, and
  // stops before writing anything. The page asks every question this way, then starts its 10-second "Click to undo" wait.
  asking_: false,

  // The changes whose questions the page asks before its wait: the entry the page calls -> the action behind it.
  ASKABLE_: {
    assignDevice: function (t, a) { return Actions.assign(t, a[0], a[1], a[2]); },
    swapDevices: function (t, a) { return Actions.swap(t, a[0], a[1], a[2]); },
    swapOut: function (t, a) { return Actions.swapOut(t, a[0], a[1], a[2], a[3]); },
    triangleSwap: function (t, a) { return Actions.triangle(t, a[0], a[1]); },
    deleteDevice: function (t, a) { return Actions.remove(t, a[0], a[1], a[2]); },
    addDevice: function (t, a) { return Actions.add(t, a[0], a[1]); },
    editDevice: function (t, a) { return Actions.edit(t, a[0], a[1], a[2]); },
    fillDevice: function (t, a) { return Actions.fill(t, a[0], a[1], a[2]); },
    setNumber: function (t, a) { return Actions.setNumber(t, a[0], a[1], a[2]); },
    unassignDevice: function (t, a) { return Actions.unassign(t, a[0], a[1]); },
    setRole: function (t, a) { return Actions.setRole(t, a[0], a[1], a[2], a[3]); }
  },

  /**
   * Rule 91 (jbromberg, 2026-12-22): the same change as the entry `fn` makes, as far as every question and refusal, but writing
   * nothing. The answer is what the real call would say first: an open question (`warranty`, `suspended`, `school`, `personal`,
   * `numberMove`, `taken`), a refusal (stale, deleted, no room), or `{ ok: true, ready: true }` when nothing is left to ask. The page
   * asks each question, adds the answer to the options, asks again, and starts its wait only on `ready`.
   * @param {{email: string, admin: boolean}} tech @param {string} fn an entry of ASKABLE_ @param {Array} args the entry's arguments
   * @return {Object}
   */
  askFirst: function (tech, fn, args) {
    var call = Object.prototype.hasOwnProperty.call(Actions.ASKABLE_, fn) ? Actions.ASKABLE_[fn] : null;
    if (!call) throw Debug.userError('That change has no questions to ask first.');
    Actions.asking_ = true;
    try { return call(tech, Array.isArray(args) ? args : []); } finally { Actions.asking_ = false; }
  },

  // The warnings for the numbers this transaction left outside their school's range: a device whose number, school or role
  // changed (or that is new) and now holds a number below or above the range its school has for the role (Plan.rangeNotes).
  rangeLines_: function (changes) {
    var items = [];
    changes.forEach(function (c) {
      var a = c.after, b = c.before;
      if (!a || !a.number || !Plan.numbered(a.role)) return;
      if (b && b.number === a.number && b.school === a.school && b.role === a.role) return;
      items.push({ role: a.role, school: a.school, number: a.number });
    });
    return Plan.rangeNotes(items);
  },

  // The queue's progress for an answer, or null: a bar that cannot be read must not turn a saved change into an error.
  progressOrNull_: function () { try { return GAdminQueue.progress(); } catch (e) { return null; } },

  // opts.googleOnly: the change touched no record (Advance grades and its Undo), so the failure text does not claim a save in the master record.
  report: function (tx, results, opts) {
    var waiting = results.some(function (r) { return r.gadmin === 'waiting'; });
    var trouble = results.filter(function (r) { return r.gadmin === 'refused' || r.gadmin === 'unknown'; });
    var message = 'Saved.', rep = { ok: true, txId: tx.id, devices: results };
    if (trouble.length) {
      message = (opts && opts.googleOnly ? 'The master record did not change. ' : 'Saved in the master record. ') + 'Google Admin ' + trouble.map(function (r) {
        return (r.gadmin === 'unknown' ? 'may not have taken ' : 'refused ') + r.serial;
      }).join(', ') + ': check it in the Log. ' + (trouble.length === 1 ? 'It stays' : 'They stay') + ' in the queue (' + Gate.statusPlace() + ') and ' + (trouble.length === 1 ? 'is' : 'are') + ' tried again tonight.';
    }
    // Rule 83: a refused blank does not stop the deprovision; what was left on the device is one note in its history.
    var noted = results.filter(function (r) { return r.noted; }).map(function (r) { return r.serial; });
    if (noted.length) message += ' ' + noted.join(', ') + (noted.length === 1 ? ' was' : ' were') + ' deprovisioned anyway: Google Admin would not blank ' + (noted.length === 1 ? 'its' : 'their') +
      ' user, location or Asset ID, so what is left on ' + (noted.length === 1 ? 'it' : 'them') + ' is saved as a note in ' + (noted.length === 1 ? 'its' : 'their') + ' history.';
    var behind = results.filter(function (r) { return r.parkedBehind; }).map(function (r) { return r.serial; });
    if (behind.length) message += ' ' + behind.join(', ') + (behind.length === 1 ? ' has' : ' have') + ' an earlier change that Google Admin keeps refusing: ' + (behind.length === 1 ? 'it is' : 'they are') + ' parked in the queue until an admin presses Try again (Management \u2192 Status). This change was written without ' + (behind.length === 1 ? 'it' : 'them') + '.';
    var back = results.filter(function (r) { return r.restored && r.deprovisioned; }).map(function (r) { return r.serial; });
    if (back.length) message += ' Google Admin shows ' + back.join(', ') + ' deprovisioned: re-enroll it in Google Admin by hand (the tool cannot).';
    var kept = results.filter(function (r) { return r.kept; }).map(function (r) { return r.serial; });
    if (kept.length) message += ' Google Admin was not touched: ' + (kept.length === 1 ? kept[0] + ' keeps whatever it holds' : 'the ' + kept.length + ' devices keep whatever they hold') +
      ' there. An Undo of an Add changes the master record only; Audit lists what Google Admin holds as \u201cIn GAdmin, not in the record\u201d until it is added again.';
    if (waiting) {
      var why = GAdminQueue.waitReason(), n = results.filter(function (r) { return r.gadmin === 'waiting'; }).length;
      var heldN = results.filter(function (r) { return r.held; }).length; // an earlier change of the device still waits for approval (rule 71)
      var queue = results.some(function (r) { return r.queued; }) ? Actions.progressOrNull_() : null;
      if (why === 'off') message += ' Google Admin waits: writes are off.';
      else if (why === 'approval' || heldN) { n = why === 'approval' ? n : heldN; message += ' Google Admin waits for an admin\u2019s approval (' + n + (n === 1 ? ' device' : ' devices') + '): ' + Gate.statusPlace() + '.'; }
      else if (results.some(function (r) { return r.late; })) message += ' Google Admin could not be written to just now (something went wrong after the save): ' + (n === 1 ? 'this change waits' : 'these changes wait') + ' in the queue and ' + (n === 1 ? 'is' : 'are') + ' written by itself within a few minutes (the bar at the top shows how far it has got).';
      else if (results.some(function (r) { return r.busy; })) message += ' Google Admin is busy with another run: ' + (n === 1 ? 'this change waits' : 'these changes wait') + ' in the queue and ' + (n === 1 ? 'is' : 'are') + ' written next (the bar at the top shows how far it has got).';
      else if (queue) message += ' Google Admin is catching up: ' + queue.written + ' of ' + queue.total + ' written.';
      else message += ' Google Admin waits: a write did not finish.';
      if (queue) { rep.gadminQueue = queue; }
    }
    var lines = Actions.ouLines(results.map(function (r) { return { serial: r.serial, note: r.ou }; }));
    if (lines.length) message += ' ' + lines.join(' ');
    rep.message = message;
    return rep;
  },

  // --- GAdmin -------------------------------------------------------------

  // Whether a write may go straight to Google Admin: the switch is on (T37) and no approval is needed today (rule 71).
  writesOn: function () {
    return Actions.switchOn() && !GAdminQueue.approval().needed;
  },

  // The switch itself (T37), whatever the approval says.
  switchOn: function () {
    return Actions.writes().on;
  },

  writes: function () {
    var raw = Settings.get('GADMIN_WRITES');
    var w = { on: true };
    if (raw) { try { w = JSON.parse(raw); } catch (e) { w = { on: false, why: 'The writes setting is unreadable.' }; } }
    // A copy on the real services with no schools of its own never writes (Schools.refusal), whatever the switch says.
    var fill = w.on ? Schools.refusal() : '';
    return fill ? { on: false, why: fill, by: 'the tool', needSchools: true } : w;
  },

  // Rule 83: the Log note for the names a refused (or unanswered) blank left on a deleted device, in one line.
  // @param {Object} live the device's Google Admin record before the blank @param {string} result 'refused' or 'unknown'
  leftOnDevice_: function (live, result) {
    var left = [['annotated user', live.annotatedUser], ['annotated location', live.annotatedLocation], ['Asset ID', live.annotatedAssetId || live.assetId]]
      .filter(function (x) { return x[1]; }).map(function (x) { return x[0] + ' \u201c' + x[1] + '\u201d'; });
    return (result === 'unknown' ? 'Google Admin did not say whether it blanked this device before it was deprovisioned. It may still name: '
      : 'Google Admin would not blank this device before it was deprovisioned. Left on it: ') + left.join('; ') + '.';
  },

  /**
   * T73: the history lines a refused or unknown GAdmin notes write carried, for each of these devices, newest first:
   * the line that write added, from every such write since the device's last good notes write. A resync adds the ones
   * Google Admin does not hold. One scan of the Log for all of them.
   * @param {string[]} serials @return {Object<string, string[]>}
   */
  missedHistory: function (serials) {
    var want = {}, failed = {};
    serials.forEach(function (s) { want[s] = true; failed[s] = []; });
    function see(r) {
      if (r.system !== 'GAdmin' || r.field !== 'notes' || !want[r.serial]) return false;
      if (r.result === 'done') failed[r.serial] = [];
      else if (r.result === 'refused' || r.result === 'unknown') failed[r.serial].push(Plan.parseHistory(r['new'])[0] || '');
      return false;
    }
    // Oldest first either way. For a few devices the index gives their rows; for many, one scan is shorter than reading each one's rows.
    if (serials.length > LogIndex.FEW) Store.findLogRows(['serial', 'system', 'field', 'new', 'result'], see);
    else Store.readLogRows(Store.logRowsOf('serial', serials)).forEach(see);
    var out = {};
    serials.forEach(function (s) {
      var lines = [];
      failed[s].slice().reverse().forEach(function (l) { if (l && lines.indexOf(l) < 0) lines.push(l); });
      out[s] = lines;
    });
    return out;
  },

  // One GAdmin call: 'done', 'refused' (Google said no: nothing changed) or
  // 'unknown' (timeout or server error: it may or may not have happened).
  call: function (fn) {
    Actions.lastCall_ = null;
    try { fn(); return 'done'; } catch (e) { return Actions.classify(e); }
  },

  // What the last failed call said (HTTP status and reason), for the Log row of it: the run of failures counts an outage (no answer, not let
  // in) and not a device Google refuses for its own reasons (GAdminQueue.note_).
  lastCall_: null,
  why_: function (row) {
    if (row.result !== 'done' && Actions.lastCall_) { row.status = Actions.lastCall_.status; row.why = Actions.lastCall_.reason; }
  },

  classify: function (e) {
    Actions.lastCall_ = { status: e && e.status, reason: e && e.reason };
    var s = e && e.status;
    if (typeof s === 'number' && s >= 400 && s < 500) return 'refused';
    Debug.write('warn', 'gadmin', 'write result unknown: ' + (e && e.message));
    return 'unknown';
  },

  // The device's GAdmin rows go to the Log in batches (M6, B1): one commit for ten devices' rows, not one for each. A batch is
  // saved when ten devices' rows are waiting, when the first has waited 15 s, when a result is "unknown" (the one a technician
  // must be able to look up), and at the end of the loop (loggedBatch_). If the execution is killed between two saves, the
  // Google Admin writes of at most those few devices are missing from the Log; Audit's "behind" and "earlier change" checks
  // still show where Google Admin differs from the record.
  // GAdmin field written -> GAdmin_Copy column.
  COPY_FIELD: { annotatedUser: 'annotatedUser', annotatedLocation: 'annotatedLocation', annotatedAssetId: 'assetId',
    notes: 'notes', orgUnitPath: 'orgUnit', deprovision: 'status' },
  LOG_BATCH: 10,
  LOG_BATCH_MS: 15000,

  // note (rule 83): one more Log row, system "Note", in the same batch: what a refused blank left on a deleted device.
  logGAdmin: function (tx, serial, person, rows, wait, note) {
    var b = tx.gadminBatch_ || (tx.gadminBatch_ = { appends: [], took: [], waiting: [], devices: 0, since: now_().getTime() });
    rows.forEach(function (r) {
      b.appends.push({ tab: 'Log', record: {
        txId: tx.id, when: tx.when, tech: tx.tech, action: tx.action, serial: serial, person: person || '',
        system: 'GAdmin', field: r.field, old: r.old, 'new': r['new'], result: r.result || 'unknown'
      } });
    });
    if (note) {
      b.appends.push({ tab: 'Log', record: {
        txId: tx.id, when: tx.when, tech: tx.tech, action: tx.action, serial: serial, person: person || '',
        system: 'Note', field: 'note', old: '', 'new': note, result: 'done'
      } });
    }
    // What GAdmin took goes into the nightly copy at once, so Audit and the
    // Search list show it before the next copy runs.
    var took = rows.filter(function (r) { return r.result === 'done' && Actions.COPY_FIELD[r.field]; });
    if (took.length) b.took.push({ serial: serial, took: took });
    if (wait) b.waiting.push({ serial: serial, rows: rows, q: wait === true ? {} : wait });
    b.devices++;
    var unsure = rows.some(function (r) { return !r.result || r.result === 'unknown'; });
    if (b.devices >= Actions.LOG_BATCH || unsure || now_().getTime() - b.since >= Actions.LOG_BATCH_MS) Actions.flushLog(tx);
    // Rule 72: a direct write counts toward the run of failed writes like a queued one does. When it trips the switch, writes are off from
    // here on, so the rest of this run's devices go to Waiting (Actions.afterQueue_ asks Actions.writesOn before each round).
    GAdminQueue.note_(rows);
  },

  // Saves the Log rows waiting in this transaction's batch, the GAdmin_Copy rows they changed, and the Waiting rows, in one commit.
  flushLog: function (tx) {
    var b = tx.gadminBatch_;
    if (!b) return;
    tx.gadminBatch_ = null;
    var change = { appends: b.appends, updates: [] };
    var recs = {}, map = null;
    if (b.took.length) {
      map = Actions.copyMap_(tx);
      b.took.forEach(function (t) {
        var row = map.by[t.serial];
        if (!row) return;
        var rec = recs[t.serial] || (recs[t.serial] = Object.assign({}, row));
        t.took.forEach(function (r) { rec[Actions.COPY_FIELD[r.field]] = r['new']; });
      });
      Object.keys(recs).forEach(function (s) { change.updates.push({ tab: 'GAdmin_Copy', row: map.by[s]._row, record: recs[s] }); });
    }
    var newlyWaiting = 0;
    if (b.waiting.length) {
      // One Waiting row for each device and transaction (T75): it keeps what was meant (for the approve screen) and the device ID.
      // The progress bar counts a device once, however many changes queue it (newlyWaiting: devices with no row before).
      var there = {}, anyRow = {};
      Store.read('Waiting').forEach(function (w) { there[w.serial + '|' + w.txId] = true; anyRow[w.serial] = true; });
      b.waiting.forEach(function (w) {
        if (there[w.serial + '|' + tx.id]) return;
        there[w.serial + '|' + tx.id] = true;
        var q = Object.assign({}, w.q), id = q.id, hold = !!q.hold;
        delete q.id;
        delete q.hold;
        change.appends.push({ tab: 'Waiting', record: GAdminQueue.waitingRecord_(tx, w.serial, w.rows, q, id, hold) });
        if (!anyRow[w.serial]) { anyRow[w.serial] = true; newlyWaiting++; }
      });
    }
    Store.commit(change);
    if (newlyWaiting) GAdminQueue.noteQueued_(newlyWaiting);
    Object.keys(recs).forEach(function (s) { Object.assign(map.by[s], recs[s]); }); // the cached rows now hold what was written
  },

  // GAdmin_Copy's first row for each serial, read once for the whole transaction. Its rows only change by update here, so the row
  // numbers hold until a nightly sweep deletes or a copy appends rows; the tab's length says so, and then it is read again.
  copyMap_: function (tx) {
    var last = Store.sheet('GAdmin_Copy').getLastRow();
    if (!tx.copyMap_ || tx.copyMap_.last !== last) {
      var by = {};
      Store.read('GAdmin_Copy').forEach(function (c) { if (!by[c.serial]) by[c.serial] = c; });
      tx.copyMap_ = { last: last, by: by };
    }
    return tx.copyMap_;
  },

  // Runs fn (a loop of direct writes: the Advance grades Undo) and saves whatever Log rows are still waiting when it ends, however it ends.
  loggedBatch_: function (tx, fn) {
    try { return fn(); } finally { Actions.flushLog(tx); }
  },

  // --- the actions ----------------------------------------------------------

  requirePerson: function (ctx, email) {
    var p = ctx.people[Actions.email(email)];
    if (!p) throw Debug.userError('No user with that email in the master record’s user list.');
    return p;
  },

  // The question every assign path asks about a device that is not yet a person's own (ADR-0005 rules 32, 55, 69): a loaner,
  // lab station, kiosk, server or piece of equipment given to a person becomes their personal device and frees its number.
  // null for an assigned device, a spare, or a device with no role yet. The assignments import asks it through here too.
  // @param {Object} d the device record
  // @return {{role: string, number: string, serial: string}|null}
  personalAsk: function (d) {
    var theirs = d.role === 'assigned' || d.role === 'spare';
    return Plan.isRole(d.role) && !theirs ? { role: d.role, number: d.number || '', serial: d.serial } : null;
  },

  // The school a student's device would move to when it is given to a student whose school differs (rule 69), or ''.
  // The school is the one Core.studentPlace names: the OU the student sits in decides, IIQ's school is only a hint
  // (rules 46, 63). Staff are not asked (they work at several schools), nor are CO, OOD or a school the tool does not know.
  // @param {Object} d the device record
  // @param {Object} p the person (Actions.person)
  // @return {string} the student's school, or '' for no question
  schoolMoveTo: function (d, p) {
    if (!p || p.role !== 'student' || Core.isManual(p)) return ''; // a manual user's school is typed, not read from an OU (rule 96)
    var to = Core.studentPlace(p).school;
    if (!to || to === d.school) return '';
    if (Core.SCHOOLS.indexOf(d.school) < 0) return ''; // no school, or one that is gone (only a hand edit leaves that): the save refuses the device first (rule 6), not a question about moving it from nowhere
    var skip = { CO: true, OOD: true };
    if (skip[to] || skip[d.school] || Core.SCHOOLS.indexOf(to) < 0) return '';
    return to;
  },

  // The school a device has once it is given to the person: the student's (see schoolMoveTo) when the technician
  // answered Move, otherwise the device's own.
  // @param {Object} d the device record
  // @param {Object} p the person (Actions.person)
  // @param {Object} opts the answers (schoolMove)
  // @return {string}
  schoolAfter: function (d, p, opts) {
    return (Actions.schoolAnswer_(d, opts) === 'move' && Actions.schoolMoveTo(d, p)) || d.school;
  },

  // The answer to the school question for one device (rule 69, decision D6): a swap or triangle of students at two schools asks about each
  // device, so an answer can be given per device as opts.schoolMoves { serial: 'move' | 'keep' }. The single answer opts.schoolMove
  // still stands for every device the question named (the page's "Move them" / "Keep them where they are").
  // @return {string} 'move', 'keep', or '' when this device's question is still open
  schoolAnswer_: function (d, opts) {
    var per = opts && opts.schoolMoves && typeof opts.schoolMoves === 'object' && Object.prototype.hasOwnProperty.call(opts.schoolMoves, d.serial) ? opts.schoolMoves[d.serial] : '';
    if (per === 'move' || per === 'keep') return per;
    return opts && (opts.schoolMove === 'move' || opts.schoolMove === 'keep') ? opts.schoolMove : '';
  },

  // The questions every path that gives a device to a person asks (ADR-0005 rules 55, 69), one at a time and in this
  // order: the account is suspended; the student's school differs (move the device?); a loaner, lab station or kiosk
  // becomes personal. Each answer comes back as an option (suspendedOk, schoolMove 'move' or 'keep', personalOk).
  // Nothing is written while one is open. THE one helper: Assign (device page, Audit fixes), Add and assign, Swap,
  // Swap out, Triangle swap and the replacement on Delete all ask through it (givenTo_ for the ones that give
  // several devices at once); the imports ask the same questions with their own review rows.
  // @param {Object} d the device record
  // @param {Object} p the person (Actions.person)
  // @param {Object} opts the answers so far
  // @return {?Object} the refusal that carries the first open question, or null when every question is answered
  assignAsks: function (d, p, opts) {
    if (p.suspended && !opts.suspendedOk) return { ok: false, suspended: { email: p.email, name: Views.plainName(p) } };
    var to = Actions.schoolMoveTo(d, p);
    if (to && !Actions.schoolAnswer_(d, opts)) return { ok: false, school: { serial: d.serial, from: d.school, to: to, name: Views.plainName(p) } };
    var ask = Actions.personalAsk(d);
    if (ask && !opts.personalOk) return { ok: false, personal: ask };
    // A device that has a room loses it when it is assigned (an assigned device has no room): said before, in the same transaction after.
    if (Core.cleanRoom(d.room) && !opts.roomOk) return { ok: false, roomClear: { serial: d.serial, room: Core.cleanRoom(d.room) } };
    return null;
  },

  // assignAsks for a transaction that gives several devices to people at once (Swap, Swap out with trade, Triangle swap).
  // Every receiving person must be in People (rule 5): a leaver's device is not passed on to the leaver. The first open
  // question is the earliest of its kind over all the devices (suspended, then school, then personal, then roomClear), and when more than one
  // device asks the same question the others are named in `also`, so one answer never covers a device the technician was not shown.
  // @param {Object} ctx Actions.context()
  // @param {{d: Object, email: string, from: string}[]} receivers the device that gets the person, their email, and the serial of the device they come from
  // @param {Object} opts the answers so far
  // @return {{refusal: ?Object, people: Object[]}} the refusal to return (a question or "no longer in the user list"), or null; the people, in the receivers' order
  givenTo_: function (ctx, receivers, opts) {
    var people = [];
    for (var i = 0; i < receivers.length; i++) {
      var p = ctx.people[Actions.email(receivers[i].email)];
      if (!p) {
        return { refusal: { ok: false, message: receivers[i].from + ' is assigned to someone who is no longer in the user list, so ' + receivers[i].d.serial +
          ' cannot be given to them. Unassign or reassign ' + receivers[i].from + ' first.' }, people: people };
      }
      people.push(p);
    }
    var kinds = ['suspended', 'school', 'personal', 'roomClear'];
    var open = receivers.map(function (r, j) { return Actions.assignAsks(r.d, people[j], opts); }).filter(Boolean);
    if (!open.length) return { refusal: null, people: people };
    var rank = function (o) { for (var k = 0; k < kinds.length; k++) if (o[kinds[k]]) return k; return kinds.length; };
    var best = Math.min.apply(null, open.map(rank)), kind = kinds[best];
    var same = open.filter(function (o) { return rank(o) === best; });
    var refusal = { ok: false };
    refusal[kind] = Object.assign({}, same[0][kind]);
    if (same.length > 1) refusal[kind].also = same.slice(1).map(function (o) { return o[kind]; });
    return { refusal: refusal, people: people };
  },

  // A device gets a person: it becomes theirs (role assigned, number freed).
  // Asks first (rule 69): the result carries `suspended`, `school` (the student's school differs: opts.schoolMove 'move' takes the
  // device to it, 'keep' leaves it) or `personal` (a loaner, rule 55) until the matching option is given; see assignAsks.
  // opts.others: 'keep' (default) or 'spare' — the person's other devices.
  assign: function (tech, serial, email, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Assign', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var p = Actions.requirePerson(ctx, email);
      var ask = Actions.assignAsks(d, p, opts);
      if (ask) return ask;
      var out = [{ before: d, after: Object.assign(Actions.copy(d), { person: p.email, role: 'assigned', number: '', school: Actions.schoolAfter(d, p, opts) }) }];
      var left = Actions.othersLeave_(ctx, p, d.serial, opts.others, opts.othersNamed);
      if (left.again) return { ok: false, othersAgain: left.again };
      if (left.message) return { ok: false, message: left.message };
      return out.concat(left.changes);
    });
  },

  // What happens to the person's other devices when a new one is given to them (rules 66, 69): opts.others 'spare' makes
  // them spares, 'staffLoaner' makes them staff loaners (staff only); anything else leaves them with the person.
  // @return {{changes: Object[], message: string}} the changes, or why the answer is not allowed
  // `named` (opts.othersNamed, from the page): the serials the technician was shown when they answered. A person who holds another device by now (at any school) is
  // asked about again (`again`) instead of having that device made a spare unseen.
  othersLeave_: function (ctx, p, serial, mode, named) {
    if (mode !== 'spare' && mode !== 'staffLoaner') return { changes: [], message: '' };
    if (mode === 'staffLoaner' && p.role !== 'staff') return { changes: [], message: 'Only a staff member\u2019s old device becomes a staff loaner.' };
    var role = mode === 'spare' ? 'spare' : 'staff loaner';
    var others = ctx.devices.filter(function (o) { return o.person === p.email && o.serial !== serial; });
    if (Array.isArray(named) && others.some(function (o) { return named.indexOf(o.serial) < 0; })) {
      return { changes: [], message: '', again: { name: (p.firstName + ' ' + p.lastName).trim(), role: p.role,
        devices: others.map(function (o) { return { serial: o.serial, school: o.school, role: o.role, number: o.number, updated: o.updated }; }) } };
    }
    return { message: '', changes: others.map(function (o) { return { before: o, after: Object.assign(Actions.copy(o), { person: '', role: role }) }; }) };
  },

  // Unassigning one device. A desktop needs a room again once it has no user (an assigned device has none): the answer is then `needRoom`
  // and the page asks for it before its wait (rule 91); opts.room supplies it. Swaps, bulk runs and the rollover do not stop for it:
  // Audit's "Incomplete device" finding asks for the room afterwards.
  unassign: function (tech, serial, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Unassign', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      if (!d.person) return { ok: false, message: d.serial + ' has no assigned user.' };
      var after = Object.assign(Actions.copy(d), { person: '' });
      if (d.role === 'assigned') after.role = 'spare';
      if (Core.cleanRoom(opts.room)) after.room = Core.cleanRoom(opts.room);
      var why = !after.room && Actions.roomWhy(ctx, after);
      if (why) return Object.assign(Actions.needRoom(why), { serial: d.serial, school: after.school, roomList: Rooms.names_(Rooms.index()[after.school]),
        message: 'Type the room. A ' + why + ' needs one once it has no user.' });
      var offList = Rooms.settle(d, after, 0); // a room typed here is on the school's list, when it has one
      if (offList) return offList;
      return [{ before: d, after: after }];
    });
  },

  // Triangle swap (CONTEXT.md, T09 round 15: "triangle swaps stay an Audit fix"):
  // three assigned devices pass their users round, one transaction. moves =
  // [{ serial, person }] x 3; the three new users must be the three current ones.
  // Each device that gets a new user asks the assign questions (rule 69), and a user who is no longer in People gets nothing (rule 5).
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
      var heldBy = {};
      ds.forEach(function (d) { heldBy[d.person] = d.serial; });
      var asked = Actions.givenTo_(ctx, ds.map(function (d, i) { return { d: d, email: next[i], from: heldBy[next[i]] }; }), opts);
      if (asked.refusal) return asked.refusal;
      return ds.map(function (d, i) { return { before: d, after: Object.assign(Actions.copy(d), { person: next[i], school: Actions.schoolAfter(d, asked.people[i], opts) }) }; });
    });
  },

  // Simple swap: two devices trade users (T09 round 15). Each device that gets a user asks the assign questions
  // (rule 69: a suspended account, a student at another school, a loaner, lab station or kiosk becoming personal), and a user
  // who is no longer in People gets nothing (rule 5).
  swap: function (tech, serialA, serialB, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Swap', opts.seen, function (ctx) {
      var a = Actions.device(ctx, serialA);
      var b = Actions.device(ctx, serialB);
      if (a.serial === b.serial) return { ok: false, message: 'Pick two different devices.' };
      if (!a.person && !b.person) return { ok: false, message: 'Neither device has a user, so there is nothing to swap.' };
      var receivers = [];
      if (b.person) receivers.push({ d: a, email: b.person, from: b.serial });
      if (a.person) receivers.push({ d: b, email: a.person, from: a.serial });
      var asked = Actions.givenTo_(ctx, receivers, opts);
      if (asked.refusal) return asked.refusal;
      var personFor = {};
      receivers.forEach(function (r, i) { personFor[r.d.serial] = asked.people[i]; });
      function give(d, email) {
        return Object.assign(Actions.copy(d), email ? { person: email, role: 'assigned', number: '', school: Actions.schoolAfter(d, personFor[d.serial], opts) }
          : { person: '', role: 'spare', number: d.number });
      }
      return [{ before: a, after: give(a, b.person) }, { before: b, after: give(b, a.person) }];
    });
  },

  // Swap out (T09 round 32): the user gets another device; their old one
  // becomes a spare. opts.trade: the new device's user takes the old one.
  // Both receiving devices ask the assign questions (rule 69), and a trade partner who is no longer in People gets nothing (rule 5).
  swapOut: function (tech, email, oldSerial, newSerial, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Swap out', opts.seen, function (ctx) {
      var p = Actions.requirePerson(ctx, email);
      var old = Actions.device(ctx, oldSerial);
      var neu = Actions.device(ctx, newSerial);
      if (old.serial === neu.serial) return { ok: false, message: 'Pick a different device.' };
      if (old.person !== p.email) return { ok: false, message: old.serial + ' is not assigned to that user any more.' };
      var other = neu.person;
      var trading = !!(opts.trade && other);
      var receivers = [{ d: neu, email: p.email, from: old.serial }];
      if (trading) receivers.push({ d: old, email: other, from: neu.serial });
      var asked = Actions.givenTo_(ctx, receivers, opts);
      if (asked.refusal) return asked.refusal;
      var oldAfter = Object.assign(Actions.copy(old), { person: '', role: 'spare' });
      if (trading) Object.assign(oldAfter, { person: other, role: 'assigned', school: Actions.schoolAfter(old, asked.people[1], opts) });
      return [
        { before: neu, after: Object.assign(Actions.copy(neu), { person: p.email, role: 'assigned', number: '', school: Actions.schoolAfter(neu, asked.people[0], opts) }) },
        { before: old, after: oldAfter }
      ];
    });
  },

  // What a number is (rule 39): letters, digits and dashes, 12 at most. One sentence for Number…, Change role, Add and Import.
  NUMBER_SHAPE: 'A number is letters, digits and dashes, 12 at most.',

  // The refusal for a number typed on a role that takes none: only the numbered roles hold one (rule 39, T72).
  noNumber_: function (role) {
    var who = role === 'assigned' ? 'An assigned device' : role === 'equipment' ? 'Equipment' : 'A ' + role;
    return { ok: false, message: who + ' has no number: only ' + Object.keys(Plan.NUMBER_PREFIX).map(function (r) { return r + 's'; }).join(', ') + ' do. Change its role first.' };
  },

  // Number… (T09 round 15). A number another device at the school holds (Plan.numberKey: L03 is L3) is a
  // number move only with opts.move; otherwise the page is told who holds it. Only a role that takes a number
  // holds one: typing nothing still clears a stray one.
  setNumber: function (tech, serial, typed, opts) {
    opts = opts || {};
    return Actions.run(tech, 'Number', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var n = Plan.normaliseNumber(d.role, typed);
      if (n && !Plan.numbered(d.role)) return Actions.noNumber_(d.role);
      if (n && !Plan.validNumber(n)) return { ok: false, message: Actions.NUMBER_SHAPE };
      var holder = n && Plan.holderOf(d.role, n, d.school, ctx.devices, d.serial);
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
      if (n && !Plan.validNumber(n)) return { ok: false, message: Actions.NUMBER_SHAPE };
      var holder = n && Plan.holderOf(role, n, after.school, ctx.devices, d.serial);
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
      if (after.role === 'assigned' && Core.cleanRoom(opts.room)) return Actions.noRoom();
      if (Core.cleanRoom(opts.room)) after.room = Core.cleanRoom(opts.room);
      var why = !after.room && Actions.roomWhy(ctx, after);
      if (why) return Actions.needRoom(why);
      var offList = Rooms.settle(d, after, 0); // a room typed here is on the school's list, when it has one
      if (offList) return offList;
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
    var moved = null;
    var res = Actions.run(tech, 'Fill in device', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var after = Actions.copy(d);
      if ('school' in fields) after.school = String(fields.school);
      if (role !== null) {
        var refused = Actions.applyRole_(ctx, d, after, role, opts.number);
        if (refused) return refused;
      }
      if (after.role === 'assigned' && Core.cleanRoom(fields.room)) return Actions.noRoom();
      if (Core.cleanRoom(fields.room)) after.room = Core.cleanRoom(fields.room);
      if (!after.school) return { ok: false, message: 'Pick a school.' };
      if (!after.role) return { ok: false, message: 'Pick a role.' };
      var why = !after.room && Actions.roomWhy(ctx, after);
      if (why) return Actions.needRoom(why);
      var offList = Rooms.settle(d, after, function () { return Actions.roomWhy(ctx, after); }); // on the school's list, when it has one
      if (offList) return offList;
      // A school given to a device that already has a number keeps one device to a number there (rules 39, 67, T68);
      // a role given in the same step has chosen its own number (applyRole_).
      moved = 'school' in fields && role === null ? Actions.schoolNumber_(ctx, d, after, opts) : null;
      if (moved && moved.ok === false) return moved;
      return [{ before: d, after: after }];
    });
    if (res && res.ok && moved) res.message = (res.message ? res.message + ' ' : '') + moved.text;
    return res;
  },

  // Room, device notes, warranty end, school, model, MAC and name (T63).
  edit: function (tech, serial, fields, opts) {
    opts = opts || {};
    fields = fields || {};
    var allowed = { room: 60, notes: 5000, warrantyEnd: 10, school: Schools.CODE_MAX, model: 80, mac: 20, name: Actions.NAME_MAX, deliberateSpare: 3 };
    if ('deliberateSpare' in fields) {
      var ds = String(fields.deliberateSpare || '').trim().toLowerCase();
      if (ds !== '' && ds !== 'yes') throw Debug.userError('"Deliberately a spare" is yes or blank.');
      fields.deliberateSpare = ds;
    }
    if ('mac' in fields) {
      if (String(fields.mac).trim() && !Actions.mac(fields.mac)) throw Debug.userError('A MAC is 12 hex digits, like 00:1a:2b:3c:4d:5e.');
      fields.mac = Actions.mac(fields.mac);
    }
    if ('school' in fields && Core.SCHOOLS.indexOf(String(fields.school)) < 0) throw Debug.userError('Pick a school.');
    Object.keys(fields || {}).forEach(function (f) {
      if (!(f in allowed)) throw Debug.userError('That field cannot be edited here.');
      if (String(fields[f]).length > allowed[f]) throw Debug.userError('That value is too long.');
    });
    if ('name' in fields) fields.name = Actions.name(fields.name);
    if (fields.warrantyEnd && !/^\d{4}-\d\d-\d\d$/.test(fields.warrantyEnd)) throw Debug.userError('Warranty end is a date like 2027-06-30.');
    var only = Object.keys(fields || {});
    var action = only.length === 1 ? { room: 'Edit room', notes: 'Edit device notes', warrantyEnd: 'Edit warranty end', school: 'Move school', model: 'Edit model', mac: 'Edit MAC', name: 'Edit name', deliberateSpare: 'Deliberately a spare' }[only[0]] : 'Edit device';
    var moved = null;
    var res = Actions.run(tech, action, opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var after = Actions.copy(d);
      only.forEach(function (f) { after[f] = f === 'room' ? Core.cleanRoom(fields[f]) : String(fields[f]); });
      if (fields.deliberateSpare && d.role !== 'spare') return { ok: false, message: serial + ' is not a spare, so it cannot be marked as deliberately a spare.' };
      if ('room' in fields && after.role === 'assigned' && after.room && after.room !== d.room) return Actions.noRoom(); // an assigned device has no room
      // A kiosk, a piece of equipment and a desktop keep a room (T46).
      var why = 'room' in fields && !after.room && Actions.roomWhy(ctx, after);
      if (why) return Actions.needRoom(why);
      var offList = Rooms.settle(d, after, function () { return Actions.roomWhy(ctx, after); }); // on the school's list, when it has one
      if (offList) return offList;
      // A device keeps its number at the new school unless another device there holds it (rules 39, 67, T68).
      moved = 'school' in fields ? Actions.schoolNumber_(ctx, d, after, opts) : null;
      if (moved && moved.ok === false) return moved;
      return [{ before: d, after: after }];
    });
    if (res && res.ok && moved) res.message = (res.message ? res.message + ' ' : '') + moved.text;
    return res;
  },

  // A device that moves school keeps its number, unless another device at the new school holds it: then the number
  // becomes the next free one there (rules 39, 67). Without opts.numberOk the technician is asked first and nothing
  // is written (the page shows the question, as it does for rule 55's "becomes a personal device"). The answer carries
  // the number the technician was shown, `numberOk: { to: 'L2' }` ('' when the device has none there): when the number it
  // would take now is another one (someone took L2 meanwhile), the question is asked again with the new number and nothing is
  // written. Sets after.number.
  // Returns null when the number is not in question, a refusal { ok: false, numberMove, message } to ask, or
  // { text } (the sentence for the result) once it is agreed.
  schoolNumber_: function (ctx, d, after, opts) {
    var mv = Plan.numberAtSchool(d, after.school, ctx.devices);
    if (!mv.changed) return null;
    var text = d.number + ' is already used at ' + after.school + ', so ' + (mv.number ? 'it is now ' + mv.number : 'it has no number there') + '.';
    var shown = opts.numberOk && typeof opts.numberOk === 'object' ? opts.numberOk.to : undefined;
    if (shown !== mv.number) {
      var range = mv.number ? Plan.rangeNote(d.role, after.school, mv.number) : ''; // rule 65: said before the technician agrees, too
      var ask = { serial: d.serial, number: d.number, to: mv.number, school: after.school };
      if (range) ask.range = range;
      return { ok: false, numberMove: ask,
        message: d.serial + ' has the number ' + d.number + ', which is already used at ' + after.school + '. ' + (mv.number ? 'It would become ' + mv.number + '.' : 'It would have no number there.') + (range ? ' ' + range : '') };
    }
    after.number = mv.number;
    return { text: 'Its number ' + text };
  },

  // Deleting a device (CONTEXT.md): out of inventory, into Deleted_Devices, and
  // deprovisioned in GAdmin. Broken or e-waste under warranty warns first.
  // opts.replacement (ADR-0005 rule 56): the serial of a free repair loaner or spare at the same school that
  // becomes the deleted device's user's own device, in the same transaction (one Undo). A loaner asks first
  // the questions an Assign asks (rule 69: `suspended`, `school`, `personal`) until each is answered. The warranty warning always comes before them.
  remove: function (tech, serial, reason, opts) {
    opts = opts || {};
    var why = String(reason || '').trim();
    var kind = why.split(':')[0].trim().toLowerCase();
    if (Actions.REASONS.indexOf(kind) < 0) throw Debug.userError('Pick a reason: lost, broken, e-waste or other.');
    return Actions.run(tech, 'Delete', opts.seen, function (ctx) {
      var d = Actions.device(ctx, serial);
      var today = today_();
      var repl = null;
      if (opts.replacement) {
        repl = Actions.replacementFor(ctx, d, opts.replacement);
        if (repl.ok === false) return repl;
      }
      var held = Actions.warrantyHold(d, kind, today);
      if (held && !opts.warrantyOk) return { ok: false, warranty: held };
      // Rules 56, 69: the replacement is given to the student, so it asks what an Assign asks.
      var who = repl && ctx.people[d.person];
      var ask = repl && Actions.assignAsks(repl, who, opts);
      if (ask) return ask;
      var out = [{ before: d, after: null, reason: why.slice(0, 200), extraLog: held ? [Actions.warrantyLog(held)] : undefined }];
      if (repl) out.push({ before: repl, after: Object.assign(Actions.copy(repl), { person: d.person, role: 'assigned', number: '', school: Actions.schoolAfter(repl, who, opts) }) });
      return out;
    });
  },

  // Rule 57, one warranty rule for every delete path (device page, Audit fix, Bulk, replacement delete): a device still
  // under warranty that is deleted as broken or e-waste (or with a reason of no known kind, as a bulk reason can be) asks
  // for "Delete anyway" first. A device deleted as lost, or as other, asks nothing.
  // @param {Object} d the device record
  // @param {string} kind the delete reason's kind: lost, broken, e-waste, other, or '' when unknown
  // @param {string} today YYYY-MM-DD
  // @return {string} the warranty end date when the warning applies, else ''
  warrantyHold: function (d, kind, today) {
    return d.warrantyEnd && d.warrantyEnd >= today && kind !== 'lost' && kind !== 'other' ? d.warrantyEnd : '';
  },

  // The Log line that records the technician's "Delete anyway" (rule 57): a Record entry on the deleted device.
  warrantyLog: function (date) { return { field: 'warranty', old: date, 'new': 'under warranty; Delete anyway confirmed' }; },

  // The kind of a bulk delete's typed reason: lost, broken, e-waste or other when it starts with one, else ''.
  // The reason stored for a bulk delete is "bulk: <what the admin typed>"; both forms read.
  // @param {string} reason
  // @return {string}
  reasonKind: function (reason) {
    var m = /^(lost|broken|e-waste|other)\b/.exec(String(reason || '').trim().toLowerCase().replace(/^bulk:\s*/, ''));
    return m ? m[1] : '';
  },

  // Rule 59: Meraki's "still online" watch covers every reason a device may be gone or lost: lost and other,
  // also from a bulk delete ("bulk: lost: ...").
  lostWatch: function (reason) {
    var k = Actions.reasonKind(reason);
    return k === 'lost' || k === 'other';
  },

  // The replacement a deleted device's user gets (rule 56): a free repair loaner or spare, at the same
  // school, in inventory. The deleted device must have a user, and that user must still be in People (rule 5).
  // Returns the replacement's record, or a refusal.
  replacementFor: function (ctx, d, replacement) {
    if (!d.person) return { ok: false, message: d.serial + ' has no assigned user, so there is nobody to give a replacement to.' };
    if (!ctx.people[d.person]) return { ok: false, message: 'The user of ' + d.serial + ' is no longer in the user list, so a replacement cannot be given to them.' };
    var r = Actions.device(ctx, replacement);
    if (r.serial === d.serial || r.person || (r.role !== 'repair loaner' && r.role !== 'spare') || r.school !== d.school) {
      return { ok: false, message: r.serial + ' is not a free repair loaner or spare at ' + d.school + '.' };
    }
    return r;
  },

  undelete: function (tech, serial, opts) {
    opts = opts || {};
    serial = Actions.serial(serial);
    return Actions.run(tech, 'Undelete', opts.seen, function (ctx) {
      if (ctx.bySerial[serial]) return { ok: false, message: serial + ' is already in inventory.' };
      var rows = Store.read('Deleted_Devices').filter(function (a) { return a.serial === serial; });
      var a = rows[rows.length - 1];
      if (!a) return { ok: false, message: 'No deleted device with serial ' + serial + '.' };
      var back = Actions.asBareSpare(a);
      // Rule 6: a deleted device always has a school, because nothing saves one without it. A row that has none, or one that is not in
      // Management → Schools, was edited in the Sheet by hand: it is refused with the tab and column to correct, never asked about.
      var bad = Actions.deletedRowFault_(a);
      if (bad) return { ok: false, message: bad };
      return [{ before: null, after: back, deleted: a }];
    });
  },

  // Why a Deleted_Devices row cannot come back (Undelete, an import, Undo of a delete), or '' when it can: its School cell is blank or is not a
  // school in Management → Schools. Nothing the tool does leaves a deleted row like that (rule 6), so it was edited by hand in the Sheet.
  deletedRowFault_: function (row) {
    var school = String(row && row.school || '').trim();
    if (school && Core.schoolOf(Core.getSchools(), school)) return '';
    return row.serial + ' cannot come back: the School cell of its row in the Deleted_Devices tab ' + (school ? 'names ' + school + ', which is not in Management \u2192 Schools' : 'is blank') +
      '. Nothing the tool does leaves a deleted device that way, so the Sheet was edited by hand. An admin types a school code from Management \u2192 Schools in the School column of that row, then it can be tried again.';
  },

  /**
   * What Google Admin already holds for a serial, shown before Add writes anything (ADR-0005 rule 62): its annotated user,
   * Asset ID, location and OU, and the choice to pre-fill the Add dialog with. Read only: no Log row, no record, no write
   * to Google Admin. A Google read that fails falls back to the nightly copy; `fromCopy` reads only the copy (an import review
   * looks at many serials, so it makes no Google calls).
   *  - the person Google names (an account in People that is not suspended or a technician): an assignee;
   *  - else an Asset ID that is a loaner or station number of a numbered role and not held by another device at that school;
   *  - else a spare (with `note` when the number is held).
   * @param {string} serial
   * @param {boolean=} fromCopy read the nightly copy only
   * @return {Object} { ok, found, serial, status, user, userName, assetId, location, orgUnit, school, suggest, note }
   */
  googleHolds: function (serial, fromCopy, pre) {
    serial = Actions.serial(serial);
    var live = null;
    if (!fromCopy) { try { live = Services.gadmin().getDevice(serial); } catch (e) { live = null; } }
    pre = pre || Actions.holdsContext();
    var copy = pre.copy[serial];
    if (!live && !copy) return { ok: true, found: false, serial: serial };
    var c = live ? { annotatedUser: live.annotatedUser, annotatedLocation: live.annotatedLocation, assetId: live.annotatedAssetId, orgUnit: live.orgUnitPath, status: live.status }
      : { annotatedUser: copy.annotatedUser, annotatedLocation: copy.annotatedLocation, assetId: copy.assetId, orgUnit: copy.orgUnit, status: copy.status };
    var named = Audit.namedUser(c.annotatedUser, pre.people, pre.techs, pre.names);
    var person = named ? pre.byEmail[named] || null : null;
    var out = { ok: true, found: true, serial: serial, status: c.status || '', user: person ? person.email : '', userName: person ? Views.plainName(person) : String(c.annotatedUser || ''), assetId: c.assetId || '',
      location: c.annotatedLocation || '', orgUnit: c.orgUnit || '', school: Core.schoolOfOu(c.orgUnit),
      suggest: { kind: 'spare' } };
    if (person && person.suspended !== 'yes') {
      out.suggest = { kind: 'assigned', person: person.email };
      return out;
    }
    var asset = String(c.assetId || '').trim().toUpperCase();
    var role = Plan.roleOfNumber(asset); // only an Asset ID shaped like a number of that role: "S12", never "SURFACE3"
    if (role) {
      var held = out.school && Plan.holderOf(role, asset, out.school, pre.devices());
      if (held) out.note = asset + ' is held by ' + held.serial + ' at ' + out.school + '.';
      else out.suggest = { kind: 'numbered', role: role, number: asset };
    }
    return out;
  },

  /**
   * What googleHolds reads, read once: the nightly Google Admin copy by serial (the first row of a serial), the user list with
   * its name index, the technicians, and the record's devices (read when a numbered Asset ID first needs them). A review of
   * many serials, the Devices import, builds this once and passes it to every googleHolds call; a page call for one serial
   * builds its own. (Rereading the copy, the user list and the technicians for each of 300 rows took 99 s, review-quality.md B1.)
   * @param {Object[]=} devices the record's devices when the caller has them already (Actions.context().devices)
   * @return {{copy: Object, people: Object[], byEmail: Object, techs: Object, names: Object, devices: function(): Object[]}}
   */
  holdsContext: function (devices) {
    var copy = {}, techs = {}, byEmail = {}, rows = devices || null;
    Store.read('GAdmin_Copy').forEach(function (c) { if (!copy[c.serial]) copy[c.serial] = c; });
    Store.read('Techs').forEach(function (t) { techs[t.email] = true; });
    var people = Store.read('People');
    people.forEach(function (p) { if (!byEmail[p.email]) byEmail[p.email] = p; });
    return { copy: copy, people: people, byEmail: byEmail, techs: techs, names: Audit.peopleIndex(people),
      devices: function () { if (!rows) rows = Store.read('Devices'); return rows; } };
  },

  // A device typed in by hand (T12): serial, school, role and model at least.
  // rec.person adds the device already assigned to that person (rule 66, "Add and assign"; the role is then 'assigned'), after the
  // same questions an Assign asks (rule 69). opts: suspendedOk, schoolMove, others ('spare' or 'staffLoaner': the person's other devices).
  add: function (tech, rec, opts) {
    rec = rec || {};
    opts = opts || {};
    var serial = Actions.serial(rec.serial);
    if (!/^[A-Z0-9-]{4,30}$/.test(serial)) throw Debug.userError('A serial is 4 to 30 letters, digits or dashes.');
    if (Core.SCHOOLS.indexOf(rec.school) < 0) throw Debug.userError('Pick a school.');
    var who = Actions.email(rec.person);
    var role = who ? 'assigned' : String(rec.role || '').toLowerCase();
    if (!Plan.isRole(role) || (role === 'assigned' && !who)) throw Debug.userError('Pick a role (assign a user afterwards).');
    var room = Core.cleanRoom(rec.room);
    if (String(rec.mac || '').trim() && !Actions.mac(rec.mac)) throw Debug.userError('A MAC is 12 hex digits, like 00:1a:2b:3c:4d:5e.');
    return Actions.run(tech, 'Add device', null, function (ctx) {
      if (role === 'assigned' && room) return Actions.noRoom(); // an assigned device has no room
      if (ctx.bySerial[serial]) return { ok: false, message: serial + ' is already in inventory.' };
      if (Store.read('Deleted_Devices').some(function (a) { return a.serial === serial; })) {
        return { ok: false, deleted: serial, message: serial + ' was deleted before: undelete it instead.' };
      }
      var n = Plan.numbered(role) ? (Plan.normaliseNumber(role, rec.number) || Plan.nextFreeNumber(role, rec.school, ctx.devices)) : '';
      if (n && !Plan.validNumber(n)) return { ok: false, message: Actions.NUMBER_SHAPE };
      var holder = n && Plan.holderOf(role, n, rec.school, ctx.devices);
      if (holder) return { ok: false, taken: { number: n, serial: holder.serial } };
      var why = !room && Actions.roomWhy(ctx, { serial: serial, role: role });
      if (why) return Actions.needRoom(why);
      var school = rec.school, p = null, left = { changes: [] };
      if (who) {
        p = Actions.requirePerson(ctx, who);
        var ask = Actions.assignAsks({ serial: serial, school: school, role: role, number: '' }, p, opts);
        if (ask) return ask;
        school = Actions.schoolAfter({ school: school }, p, opts);
        left = Actions.othersLeave_(ctx, p, serial, opts.others, opts.othersNamed);
        if (left.again) return { ok: false, othersAgain: left.again };
        if (left.message) return { ok: false, message: left.message };
      }
      var onList = { school: school, room: room }; // a new device's room is on its school's list, when the school has one
      var offList = Rooms.settle(null, onList, 0);
      if (offList) return offList;
      room = onList.room;
      return [{ before: null, after: {
        serial: serial, school: school, role: role, number: n, person: p ? p.email : '', room: room,
        model: String(rec.model || '').slice(0, 80), notes: String(rec.notes || '').slice(0, 5000),
        warrantyEnd: /^\d{4}-\d\d-\d\d$/.test(rec.warrantyEnd || '') ? rec.warrantyEnd : '', mac: Actions.mac(rec.mac), updated: '',
        name: Actions.name(rec.name)
      } }].concat(left.changes);
    });
  },

  // The GAdmin fields an Audit fix asks to write (opts.fields): the field its finding is about. Names the tool does not write are dropped;
  // none left (or none given) is the whole device, as the device page's own "write the record" button wants it.
  onlyFields_: function (opts) {
    var want = opts && Array.isArray(opts.fields) ? opts.fields.map(String) : [];
    return Plan.GADMIN_FIELDS.filter(function (f) { return want.indexOf(f) >= 0; });
  },

  // A change that touches no record row (Write record to Google Admin, Retry Google Admin): the same path as every other change. Its Waiting
  // rows (and Log rows) are committed together, then the small ones are written at once and the big ones left to the timed job.
  queueOnly_: function (tech, tx, ctx, changes) {
    var inline = !GAdminQueue.isBig(changes.length) && Actions.writesOn();
    var q = Store.withLock(function () {
      var r = GAdminQueue.queue(tx, ctx, changes, tech, { inline: inline });
      if (r.queued) Store.commit(tx);
      return r;
    });
    return Actions.afterQueue_(tx, changes, ctx, q, inline);
  },

  // Writes the record's values to GAdmin for one device, changing nothing in
  // the record: the Audit fix for a wrong OU or a hand-edited annotation.
  // Only the fields that differ are written, so a device that already
  // matches is left alone (T05). An Audit fix passes opts.fields: it writes
  // the field its finding is about and leaves the rest (D9, 2026-12-28).
  resync: function (tech, serial, opts) {
    serial = Actions.serial(serial);
    var ctx = Actions.context();
    var stale = Actions.stale(ctx, opts && opts.seen);
    if (stale) return { ok: false, stale: stale };
    if (!ctx.bySerial[serial] && Actions.isDeleted(ctx, serial)) return Actions.retryDeleted_(tech, ctx, serial);
    var d = Actions.device(ctx, serial);
    // Rule 6: what Google Admin should hold is worked out from the record, which a device with no school or role does not have yet.
    var lacking = Store.deviceFaults({ updates: [{ tab: 'Devices', row: d._row, record: d }] });
    if (lacking.length) return Actions.incompleteRefusal_(ctx, lacking);
    var tx = Store.tx(tech.email, 'Write record to Google Admin');
    var r = Actions.queueOnly_(tech, tx, ctx, [{ before: d, after: d, fields: [], resync: true, only: Actions.onlyFields_(opts), missedLines: Actions.missedHistory([serial])[serial] }])[0];
    if (r.gadmin === 'same') return { ok: true, txId: null, devices: [r], message: Actions.alreadyMatches_(opts) };
    if (r.gadmin === 'none') return { ok: false, message: serial + ' is not in Google Admin.' };
    return Actions.report(tx, [r]);
  },

  // "Google Admin already matches the record." for a whole-device write; an Audit fix that wrote only its own fields says which (D9).
  alreadyMatches_: function (opts) {
    var only = Actions.onlyFields_(opts);
    return only.length ? 'Google Admin already matches the record for ' + only.map(function (f) { return Audit.FIELD_NAMES[f] || f; }).join(', ') + '.' : 'Google Admin already matches the record.';
  },

  // Retry Google Admin for a deleted device (rule 58, Resync of a deleted device and the deletedActive fix): the same
  // blank-then-deprovision a delete runs, again. It changes nothing in the record, so a deleted device stays bare (rules 7, 8).
  retryDeleted_: function (tech, ctx, serial) {
    var row = Actions.deletedSerials(ctx)[serial];
    var tx = Store.tx(tech.email, 'Retry Google Admin');
    var r = Actions.queueOnly_(tech, tx, ctx, [{ before: row, after: null, fields: [], resync: true }])[0];
    if (r.gadmin === 'same') return { ok: true, txId: null, devices: [r], message: 'Google Admin already matches: ' + serial + ' is blanked and deprovisioned.' };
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
    var inRecord = list.filter(function (s) { return ctx.bySerial[s]; });
    // Rule 6: a device with no school or role is left out (what Google Admin should hold comes from a complete record); the others go ahead.
    var lacking = Store.deviceFaults({ updates: inRecord.map(function (s) { return { tab: 'Devices', row: ctx.bySerial[s]._row, record: ctx.bySerial[s] }; }) });
    if (lacking.length && lacking.length === inRecord.length) return Actions.incompleteRefusal_(ctx, lacking);
    var leftOut = lacking.map(function (f) { return f.serial; });
    inRecord = inRecord.filter(function (s) { return leftOut.indexOf(s) < 0; });
    var missed = Actions.missedHistory(inRecord);
    var only = Actions.onlyFields_(opts);
    var changes = inRecord.map(function (s) { var d = ctx.bySerial[s]; return { before: d, after: d, fields: [], resync: true, only: only, missedLines: missed[s] }; });
    var results = Actions.queueOnly_(tech, tx, ctx, changes);
    var done = results.filter(function (r) { return r.gadmin !== 'same' && r.gadmin !== 'none'; });
    var skipped = leftOut.length ? ' Left alone, with no school or role to pick first: ' + leftOut.slice(0, 5).join(', ') + (leftOut.length > 5 ? ' and ' + (leftOut.length - 5) + ' more' : '') + '.' : '';
    if (!done.length) return { ok: true, txId: null, devices: results, message: Actions.alreadyMatches_(opts) + skipped };
    var rep = Actions.report(tx, done);
    if (skipped) rep.message = rep.message + skipped;
    return rep;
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
    var day = today_();
    var tx = Store.tx(tech.email, 'Seen on the shelf');
    known.forEach(function (s) {
      tx.log({ serial: s, person: devices[s].person || '', system: 'Seen', field: 'seen', old: '', 'new': day + (note ? '; ' + note : '') });
    });
    Store.withLock(function () { Store.commit(tx); });
    return { ok: true, txId: tx.id, marked: known.length, unknown: unknown,
      message: known.length + ' marked seen' + (unknown.length ? '; not in inventory: ' + unknown.join(', ') : '') + '.' };
  },

  // --- undo (T15) -------------------------------------------------------------

  // What an Undo reads from the Log, read before any lock is taken (H4): the transaction's rows, and the later Record rows of the
  // devices it touched (every change to a device stamps its Updated, moves it to or from Deleted devices, or both). The touched
  // devices' stamps are read first and kept: a change saved after them reads as a different stamp inside the lock, and the
  // Undo is planned again (sameStamps_), so a field changed since is still skipped (rule 17).
  undoRead_: function (txId) {
    var ctx0 = Actions.context();
    var txNums = Store.logRowsOf('txId', [txId]);
    if (!txNums.length) throw Debug.userError('No such transaction in the Log.');
    var txRows = Store.readLogRows(txNums);
    // What came after it matters only for the devices it touched, and only their Record rows.
    var touched = {};
    txRows.forEach(function (r) { if (r.serial) touched[r.serial] = true; });
    // A transaction's Google Admin rows can land long after its Record rows (the Waiting queue's drain logs under the transaction that
    // queued the write), so what came after it starts after its last Record row, not after its last row.
    var recordRows = txRows.filter(function (r) { return r.system === 'Record'; });
    var afterRow = recordRows.length ? recordRows[recordRows.length - 1]._row : txRows[0]._row;
    var laterRows = Store.readLogRows(Store.logRowsOf('serial', Object.keys(touched), afterRow + 1))
      .filter(function (r) { return r.system === 'Record' && r.txId !== txId; });
    var serials = Object.keys(touched);
    return { txRows: txRows, laterRows: laterRows, touched: serials, stamps: Actions.undoStamps_(ctx0, serials) };
  },

  // Where each of these devices stands, as one short text each: its Updated stamp while in inventory, else its Deleted devices row.
  undoStamps_: function (ctx, serials) {
    var out = {};
    serials.forEach(function (s) {
      var d = ctx.bySerial[s];
      if (d) { out[s] = 'in:' + d.updated; return; }
      var a = Actions.deletedSerials(ctx)[s];
      out[s] = a ? 'out:' + [a.deleted, a.txId, a.school, a.role].join('|') : 'none';
    });
    return out;
  },

  sameStamps_: function (a, b) {
    return Object.keys(a).every(function (s) { return a[s] === b[s]; });
  },

  // read: undoRead_'s answer, when the caller already has it (Undo reads before its lock); else it is read here.
  undoContext: function (txId, onlySerial, read) {
    read = read || Actions.undoRead_(txId);
    var txRows = read.txRows, laterRows = read.laterRows;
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
    // What an Undo may not break (rules 5, 6, 45, 54): who is in People, which devices need a room, which schools exist.
    var rules = { isPerson: function (email) { return !!ctx.people[email]; }, needsRoom: function (rec) { return Actions.roomWhy(ctx, rec); },
      isSchool: function (code) { return Core.SCHOOLS.indexOf(String(code || '')) >= 0; } };
    var plan = Plan.undoPlan(txRows, laterRows, current, ctx.devices, onlySerial ? Actions.serial(onlySerial) : '', rules);
    return { txRows: txRows, plan: plan, ctx: ctx, current: current, stamps: Actions.undoStamps_(ctx, read.touched) };
  },

  // email -> name (People, then Former users: "Jane Doe (former)") for the people a plan's skipped fields name, so the
  // preview can say who is no longer in the user list (T68).
  undoNames_: function (plan) {
    var out = {}, namer = null;
    plan.devices.forEach(function (it) {
      it.skipped.forEach(function (s) {
        if (!s.person || out[s.person]) return;
        namer = namer || Views.namer(Views.byKey(Store.read('People'), 'email'));
        out[s.person] = namer(s.person);
      });
    });
    return out;
  },

  // The people an Undo would give a device back to whose Google account is suspended now (decision D17): the Undo goes ahead, the preview
  // says so (the Assign question "account suspended" is not asked on an Undo, rule 54).
  // @return {{serial: string, email: string, name: string}[]}
  undoSuspended_: function (plan) {
    var back = [];
    plan.devices.forEach(function (it) {
      (it.back || []).forEach(function (b) { if (b.field === 'person' && b.to) back.push({ serial: it.serial, email: b.to }); });
    });
    if (!back.length) return [];
    var people = Views.byKey(Store.read('People'), 'email'), namer = Views.namer(people);
    return back.filter(function (x) { return people[x.email] && people[x.email].suspended === 'yes'; })
      .map(function (x) { return { serial: x.serial, email: x.email, name: namer(x.email) }; });
  },

  // Why an Undo cannot go ahead before anything is read for it, or '' (plain words for the technician). Only one thing holds an Undo back
  // now: a drain has the claim while a write of this transaction (or, for one device's part, that device's own write) is waiting, so the
  // write may be on its way and the Undo would race it. A write that only waits (the approval week, writes off, a refused one) does not:
  // the Undo takes it out of the queue in the same save (ADR-0004, owner decision 2026-12-28).
  undoBlocked_: function (txId, onlySerial) {
    // Owner decision (2026-12-28): an Undo of a change whose Google Admin write still waits (the approval week, writes off, a write that did not
    // finish) goes ahead and takes the write out of the queue in the same save. It is refused only while a drain has the device's write in flight.
    var n = Actions.waitingOf_(txId, onlySerial);
    if (!n.length || !GAdminQueue.claimHeld_()) return '';
    return 'Google Admin is being written to at this moment, and ' + (n.length === 1 ? 'this change is' : 'these changes are') + ' in the same queue (a write that was cut off frees itself within ' + Math.round(GAdminQueue.BUSY_MS / 60000) + ' minutes). Try again in a minute. Nothing was undone.';
  },

  /** The Waiting rows of one transaction (of one device when `only` is given). */
  waitingOf_: function (txId, only) {
    var one = only ? Actions.serial(only) : '';
    return Store.read('Waiting').filter(function (w) { return w.txId === txId && (!one || w.serial === one); });
  },

  /**
   * An Undo takes the undone change's Waiting rows out of the queue, in the same save as the record going back: the write it stood for never
   * goes out. A device whose earlier change also waits keeps that one (it is written from the record as it now is). One Log row for each device.
   * tx.droppedSerials tells, for each device, whether its write was ever tried: 'tried' (it may have landed without an answer) or 'unsent'.
   * @param {Object} tx @param {{txId: string, only: ?string}} drop @param {Object} touched serial -> true for the devices this save changes
   * @return {number} devices whose waiting write was taken out
   */
  dropWaiting_: function (tx, drop, touched) {
    var gone = {};
    Actions.waitingOf_(drop.txId, drop.only).forEach(function (w) {
      if (touched && !touched[w.serial]) return;
      tx.del('Waiting', w._row);
      gone[w.serial] = w.lastTry || gone[w.serial] === 'tried' ? 'tried' : 'unsent';
    });
    Object.keys(gone).forEach(function (serial) {
      tx.log({ serial: serial, system: 'GAdmin', field: 'write', old: 'waiting', 'new': gone[serial] === 'tried' ? 'taken back after a try that may have reached Google Admin' : 'taken back before it was written', result: 'done' });
    });
    tx.droppedSerials = gone;
    return Object.keys(gone).length;
  },

  // The whole Undo is refused when any part of it would break a rule (owner decision 2026-12-22): every reason, in plain
  // words, and nothing written. The reasons that are only "changed since" do not count (those fields are left alone, rule 17).
  undoRefusalMessage_: function (reasons, devices) {
    var shown = reasons.slice(0, 6).map(function (r) { return r.text; });
    var more = reasons.length - shown.length;
    return 'Nothing was undone, because putting this back would break a rule. ' + shown.join(' ') + (more > 0 ? ' And ' + more + ' more (the preview lists every one).' : '') +
      (devices > 1 ? ' You can also undo the other devices one at a time: each device\u2019s own page has an Undo for it in its Log.' : '');
  },

  // Rule 89 (jbromberg, 2026-12-22): any technician may undo a single-device or Search change at any age; undoing what an admin-only
  // function wrote needs an admin ("undoing admin stuff takes admin"). BIG_RUNS_ lists every Log action such a function writes, so
  // the Undo needs what the action needed: an admin, and for a batch fix an admin or a technician who has the box ticked that covers
  // its move (Admin.mayMove). The list is complete and checked by a test that walks every admin-level function in Code.js: a new
  // admin-only action that writes a transaction fails that test until it is listed here. One device of a run that changed devices
  // (`alone`, the default) can still be undone alone from its own page; a settings change has no devices, so there is no such way round.
  // `re` matches the action with any "Undo " taken off; `many` limits the rule to a transaction that touched more than one device
  // (a Dell warranty check of one device is a technician's own, checkAllWarranties is the admin's).
  BIG_RUNS_: [
    { re: /^Bulk: /, who: 'admin', what: 'a bulk action' },
    { re: /^Summer: /, who: 'admin', what: 'a summer rollover step' },
    { re: /^Import\b/, who: 'admin', what: 'an import' },
    { re: /^Batch fix: /, who: 'batch', what: 'a batch fix' },
    { re: /^Warranty from Dell$/, who: 'admin', what: 'a Dell warranty check of several devices', many: true },
    { re: /^Summer checklist$/, who: 'admin', what: 'a choice on the summer checklist', alone: false },
    { re: /^Archive the master record$/, who: 'admin', what: 'a copy of the master record', alone: false },
    { re: /^Archive settings$/, who: 'admin', what: 'a change to the archive settings', alone: false },
    { re: /^Audit flags$/, who: 'admin', what: 'a change to the Audit flag settings', alone: false },
    { re: /^District settings$/, who: 'admin', what: 'a change to the District settings', alone: false },
    { re: /^School settings$/, who: 'admin', what: 'a change to the school settings', alone: false },
    { re: /^(Add|Change|Remove) technician$/, who: 'admin', what: 'a change to the technician list', alone: false },
    { re: /^Models$/, who: 'admin', what: 'a change to the models list', alone: false },
    { re: /^Rooms at /, who: 'admin', what: 'a change to a school\u2019s list of rooms', alone: false },
    { re: /^Full exports: /, who: 'admin', what: 'a change to who may export full files', alone: false },
    { re: /^Change the hash key$/, who: 'admin', what: 'a hash key change', alone: false },
    { re: /^Remove for good$/, who: 'admin', what: 'a removal for good', alone: false },
    { re: /^Remove old Log rows$/, who: 'admin', what: 'a Log trim', alone: false },
    { re: /^Google Admin writes o(n|ff)$/, who: 'admin', what: 'switching Google Admin writes on or off', alone: false },
    { re: /^(Approve|Reject) Google Admin writes$/, who: 'admin', what: 'a decision on waiting Google Admin writes', alone: false }
  ],

  NO_UNDO_EXPORT: 'A saved export has no Undo: delete the file in the exports folder in Drive. Nothing was undone.',

  // Why this technician may not undo this transaction, in plain words, or '' when they may (rule 89).
  // @param {Object} tech the signed-in technician (email, admin, homeSchools, batch)
  // @param {string} action the transaction's Log action @param {Object[]} txRows its Log rows @param {string=} onlySerial one device's part of it
  undoPermission_: function (tech, action, txRows, onlySerial) {
    var base = String(action || '').replace(/^Undo /, '');
    // Any technician may save an export (rule 78), and the file stays in Drive: there is nothing for an Undo to put back, for anyone.
    if (base === 'Save an export in Drive') return Actions.NO_UNDO_EXPORT;
    if (onlySerial || tech.admin) return '';
    var kind = Actions.BIG_RUNS_.filter(function (k) { return k.re.test(base); })[0];
    if (!kind) return '';
    if (kind.many) {
      var serials = {};
      (txRows || []).forEach(function (r) { if (r.serial && r.system === 'Record') serials[r.serial] = true; });
      if (Object.keys(serials).length < 2) return '';
    }
    var alone = kind.alone === false ? '' : ' You can still undo one device at a time from its own page.';
    if (kind.who === 'admin') {
      return 'Undoing ' + kind.what + ' needs an admin, because ' + (kind.alone === false ? 'making it' : 'running it') + ' did. Nothing was undone. Ask an admin to undo it.' + alone;
    }
    var pairs = {};
    txRows.forEach(function (r) { if (r.system === 'Record' && r.field === 'school' && r.old && r['new']) pairs[r.old + '>' + r['new']] = [r.old, r['new']]; });
    var denied = Object.keys(pairs).some(function (k) { return !Admin.mayMove(tech, pairs[k][0], pairs[k][1]); });
    if (!denied) return '';
    return 'Undoing ' + kind.what + ' needs the same permission as running it: the \u201cMove between schools\u201d box (for a move that leaves or enters one of your home schools) or \u201cAnywhere in the district\u201d, ticked for you on Management \u2192 Technicians, or an admin. Nothing was undone.' + alone;
  },

  // What an undo would do, for the page to show before it asks (T09 round 4).
  // `refused` lists every reason the whole Undo would be refused (empty: it may go ahead); `blocked` is a plain message when it
  // cannot start at all (a drain has a write of that transaction in flight, or the technician lacks the run's permission, rule 89).
  undoPreview: function (tech, txId, onlySerial) {
    txId = String(txId);
    var read = Actions.undoRead_(txId);
    var flagged = Flags.undoPreview(read.txRows); // T85: a flag change has no device in it: its own preview
    if (flagged) return flagged;
    var listed = Rooms.undoPreview(tech, read.txRows); // a change to a school's list of rooms with no device in it: its own preview
    if (listed) return listed;
    var calendar = Calendar.undoPreview(read.txRows); // rules 89, 92: the calendar step's choice goes back; a calendar load has no Undo
    if (calendar) return calendar;
    if (ManualUsers.isAction(read.txRows[0].action)) {
      var f0 = read.txRows[0];
      return { txId: f0.txId, action: f0.action, when: f0.when, tech: f0.tech, devices: [], knockOns: [], names: {}, refused: [], blocked: ManualUsers.NO_UNDO, gadminOnly: false, writesOn: Actions.writesOn(), waitWhy: GAdminQueue.waitReason() };
    }
    var u = Actions.undoContext(txId, onlySerial, read);
    var first = u.txRows[0];
    var blocked = Actions.undoPermission_(tech, first.action, u.txRows, onlySerial) || Actions.undoBlocked_(txId, onlySerial);
    if (SummerWrite.isAdvance_(first.action)) return Object.assign(SummerWrite.undoPreview(first.txId, first, onlySerial, blocked), { series: SummerWrite.seriesOf_(first) });
    var names = Actions.undoNames_(u.plan);
    var joined = ManualUsers.undoJoin_(u.txRows); // a join also moves flags and hidden exceptions back (m3, m4)
    var joinRecords = joined ? { records: joined.back.map(function (b) { return { text: b.text }; }), skippedRecords: joined.skipped } : {};
    return Rooms.mixIn_(Object.assign(joinRecords, {
      series: SummerWrite.seriesOf_(first), // m8: a run in parts is several transactions; the page offers "Undo the whole run"
      txId: first.txId, action: first.action, when: first.when, tech: first.tech,
      devices: u.plan.devices, knockOns: u.plan.knockOns,
      names: names,
      refused: Plan.undoRefusals(u.plan, names),
      suspended: Actions.undoSuspended_(u.plan),
      blocked: blocked,
      gadminOnly: u.plan.devices.length === 0 && !joined,
      writesOn: Actions.writesOn(),
      waitWhy: GAdminQueue.waitReason() // '', 'off' or 'approval': why a write of this Undo would wait
    }), u.txRows, onlySerial);
  },

  // Undo a transaction (or one device's part). It skips fields changed since and is a transaction of its own; it is refused
  // as a whole, with every reason, when putting something back would break a rule. GAdmin follows the record back.
  undo: function (tech, txId, onlySerial, opts) {
    opts = opts || {};
    txId = String(txId);
    var also = (opts.alsoUnassign || []).map(Actions.serial);
    // The Log is read here, outside the lock. Inside it the plan is worked out again from the records as they are then, with the
    // rows read here, and used only if no touched device changed meanwhile (undoStamps_); else it is read and planned again.
    var read = Actions.undoRead_(txId);
    var first = read.txRows[0];
    var flagUndo = Flags.undo(tech, read.txRows); // T85: a flag change is undone from its own Log rows (any technician)
    if (flagUndo) return flagUndo;
    var listUndo = Rooms.undo(tech, read.txRows); // a list-only change to a school's rooms is undone from its own Log rows (admins)
    if (listUndo) return listUndo;
    var calendarUndo = Calendar.undo(tech, read.txRows);
    if (calendarUndo) return calendarUndo;
    if (ManualUsers.isAction(first.action)) return { ok: false, message: ManualUsers.NO_UNDO };
    var denied = Actions.undoPermission_(tech, first.action, read.txRows, onlySerial); // rule 89
    if (denied) return { ok: false, denied: true, message: denied };
    var blocked = Actions.undoBlocked_(txId, onlySerial);
    if (blocked) return { ok: false, message: blocked };
    if (opts.wholeRun && !onlySerial) { // m8: every part of the run this one belongs to, the last part first
      var series = SummerWrite.seriesOf_(first);
      if (series && series.count > 1) {
        var said = [], okAll = true, n = 0;
        series.txIds.slice().reverse().forEach(function (id) {
          var r = Actions.undo(tech, id, '', {});
          if (r && r.ok !== false) n++; else okAll = false;
          said.push((r && r.message) || '');
        });
        return { ok: okAll || n > 0, txId: null, message: 'Undid ' + n + ' of ' + series.count + ' runs.' + (okAll ? '' : ' ' + said.filter(Boolean).join(' ')) };
      }
    }
    var advance = SummerWrite.undo(tech, txId, first, onlySerial); // the Google Admin only summer step has its own Undo (T71)
    if (advance) return advance;
    for (var attempt = 1; ; attempt++) {
      var joinBack = null; // the flags and hidden exceptions of a join that goes back in the same transaction (ManualUsers.js)
      var roomsBack = null; // the list part of a rename that changed devices too: goes back in the same transaction (Rooms.js)
      var res = Actions.run(tech, 'Undo ' + first.action.replace(/^Undo /, ''), null, function () {
        var u = Actions.undoContext(txId, onlySerial, read);
        if (!Actions.sameStamps_(read.stamps, u.stamps)) return { ok: false, replan: true };
        var reasons = Plan.undoRefusals(u.plan, Actions.undoNames_(u.plan));
        roomsBack = onlySerial || !Rooms.isRoomsAction(first.action) ? null : Rooms.undoPlan_(u.txRows);
        if (roomsBack) reasons = reasons.concat(roomsBack.refused);
        if (reasons.length) return { ok: false, refused: reasons, message: Actions.undoRefusalMessage_(reasons, u.plan.devices.length) };
        var out = [];
        u.plan.devices.forEach(function (item) {
          var cur = u.current[item.serial];
          if (item.inventory === 'restore') {
            // Undo of a delete does what Undelete does: a bare spare (rule 9), whatever the Log holds.
            out.push({ before: null, after: Actions.asBareSpare(cur.record), deleted: cur.record });
          } else if (item.inventory === 'remove') {
            // Undo of an Add takes the device out of the record only: no delete, no deprovision, nothing in Google Admin.
            out.push({ before: cur, after: null, unadd: true, reason: 'undo of an add' });
          } else if (item.inventory === 'delete') {
            // Undoing an Undelete deletes it again as it was: the Log entry of the undelete carries when, why, by whom.
            var inv = u.txRows.filter(function (r) { return r.serial === item.serial && r.field === 'inventory'; })[0];
            var was = inv && Actions.parseDeleted(inv.old);
            if (was) out.push({ before: cur, after: null, reason: was.reason, was: was });
            else out.push({ before: cur, after: null, reason: 'other: undo of an undelete' });
          } else if (item.back.length) {
            var after = Actions.copy(cur);
            item.back.forEach(function (b) { after[b.field] = b.to; });
            // The OU the transaction moved it from: the move goes back too (T57).
            var moved = u.txRows.filter(function (r) { return r.serial === item.serial && r.system === 'GAdmin' && r.field === 'orgUnitPath' && r.result === 'done'; })[0];
            out.push({ before: cur, after: after, restoreOu: moved ? { from: moved['new'], to: moved.old } : null });
          }
        });
        also.forEach(function (serial) {
          var ok = u.plan.knockOns.some(function (k) { return k.serial === serial; });
          var d = u.ctx.bySerial[serial];
          if (!ok || !d) return;
          out.push({ before: d, after: Object.assign(Actions.copy(d), { person: '', role: d.role === 'assigned' ? 'spare' : d.role }) });
        });
        joinBack = onlySerial ? null : ManualUsers.undoJoin_(u.txRows); // the flags and hidden exceptions a join moved go back in the same transaction
        if (!out.length && !(roomsBack && roomsBack.back.length) && !(joinBack && joinBack.back.length)) return { ok: false, message: 'Nothing to undo: every field has changed since.' };
        out.dropWaiting = { txId: txId, only: onlySerial ? Actions.serial(onlySerial) : '' };
        return out;
      }, function (tx) {
        var a = roomsBack ? Rooms.applyUndo_(tx, roomsBack) : false, b = joinBack ? ManualUsers.undoRecords_(tx, joinBack, tech.email) > 0 : false;
        return a || b;
      });
      if (!res || !res.replan) return res;
      if (attempt >= 3) throw Debug.userError('Another change was saved to one of these devices while the Undo was being prepared. Try again.');
      read = Actions.undoRead_(txId);
    }
  },

  // --- Google Admin writes switch (T37) ---------------------------------------

  setWrites: function (tech, on, why) {
    var w = on ? { on: true } : {
      on: false, why: String(why || '').trim().slice(0, 300), by: tech.email, when: now_().toISOString()
    };
    if (!on && !w.why) throw Debug.userError('Say why writes are being turned off.');
    var was = Actions.writes();
    var tx = Store.tx(tech.email, on ? 'Google Admin writes on' : 'Google Admin writes off');
    tx.log({ system: 'Setting', field: 'gadminWrites', old: was.on ? 'on' : 'off', 'new': on ? 'on' : 'off: ' + w.why });
    // The Log row first, then the setting, inside one lock: a save that fails leaves the switch as it was, and a switch is never changed without its row.
    Store.withLock(function () {
      Store.commit(tx);
      Settings.set('GADMIN_WRITES', JSON.stringify(w));
    });
    if (on) { GAdminQueue.resetFails(); GAdminQueue.kick(); } // a run of failures starts counting again; what waited starts draining
    return Actions.writes();
  },

  // "Write them now…": every waiting device that may be written (not those still waiting for approval) goes to Google Admin now,
  // from the master record as it is today (T75: GAdminQueue.catchUp, the same drain the timed job runs). Stops inside the time
  // budget; the rest keep waiting.
  catchUp: function (tech) {
    return GAdminQueue.catchUp(tech);
  }
};
