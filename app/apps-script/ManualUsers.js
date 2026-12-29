// ManualUsers: a person added by hand because they have no district email (T85, ADR-0005 rule 96), for example an out-of-district
// student who is given a district Chromebook. Any technician adds one from the person picker (a display name, an optional student
// number, a school, student or staff, a note); only an admin removes one, and not while the person holds a device.
//
// A manual user is a People row whose Kind is "manual" and whose Email column holds an internal key, `manual-0001` style, never an
// email. The rest of the tool treats the key as the person's identity (assign, swap, the Log, exports, flags). What it never does:
// match the person to Google Admin or IIQ, let the nightly People copy move them to Former people (Copies.markFormer leaves them
// alone), or count them as having left (Core.hasLeft, rule 73). Google Admin's annotated user text for their device is the name
// and the word manual, with no email (Core.annotatedUser).
//
// Removing one moves the row to Former_People, as the nightly copy does for a person who leaves the list, so the Log and device
// history keep the name (rule 21) and the key is never given to anyone else while history still names it.

var ManualUsers = {
  NAME_MAX: 80,
  ACTIONS: ['Add manual user', 'Remove manual user'],

  /** @param {string} action a Log action @return {boolean} whether it is adding or removing a manual user (neither has an Undo) */
  isAction: function (action) { return ManualUsers.ACTIONS.indexOf(String(action || '').replace(/^Undo /, '')) >= 0; },

  NO_UNDO: 'Adding or removing a person by hand has no Undo. An admin removes a manual user from their page (it is refused while they hold a device).',

  // The key after the highest one People or Former_People has ever held (a removed one's row stays in Former_People for as long as
  // the history names it, so its key is not handed out again).
  nextKey_: function () {
    var top = 0;
    Store.read('People').concat(Views.formerRows()).forEach(function (p) {
      if (Core.isManualKey(p.email)) top = Math.max(top, Number(String(p.email).slice('manual-'.length)));
    });
    return Core.manualKey(top + 1);
  },

  /**
   * Adds a manual user (any technician).
   * @param {{email: string}} tech
   * @param {{name: string, studentId: (string|undefined), school: string, role: (string|undefined), note: (string|undefined)}} f
   *   name (the display name), studentId (optional), school (a school code), role ('student', the default, or 'staff'), note (up to 200 characters)
   * @return {{ok: boolean, txId: string, key: string, person: Object, message: string}}
   */
  add: function (tech, f) {
    f = f || {};
    var name = Actions.name(f.name);
    if (name.length < 2) throw Debug.userError('Type the person\u2019s name.');
    if (name.length > ManualUsers.NAME_MAX) throw Debug.userError('A name is up to ' + ManualUsers.NAME_MAX + ' characters.');
    var school = String(f.school == null ? '' : f.school).trim().toUpperCase();
    if (Core.SCHOOLS.indexOf(school) < 0) throw Debug.userError('Pick a school.');
    var role = String(f.role || 'student').toLowerCase();
    if (role !== 'student' && role !== 'staff') throw Debug.userError('Pick student or staff.');
    var id = String(f.studentId == null ? '' : f.studentId).trim();
    if (id && !/^[A-Za-z0-9-]{1,20}$/.test(id)) throw Debug.userError('A student number is letters, digits or dashes, up to 20, or blank.');
    var note = Flags.cleanNote(f.note);
    if (note.length > Flags.NOTE_MAX) throw Debug.userError('The note is up to ' + Flags.NOTE_MAX + ' characters.');
    var cut = name.lastIndexOf(' ');
    var first = cut < 0 ? name : name.slice(0, cut), last = cut < 0 ? '' : name.slice(cut + 1);
    return Store.withLock(function () {
      if (id && Store.read('People').some(function (p) { return p.secondId === id; })) {
        throw Debug.userError('That number is already in the user list: pick that person instead of adding one by hand.');
      }
      var key = ManualUsers.nextKey_();
      var rec = { email: key, firstName: first, lastName: last, role: role, secondId: id, school: school, schoolSource: 'manual', kind: 'manual', note: note };
      var tx = Store.tx(tech.email, 'Add manual user');
      tx.append('People', rec);
      tx.log({ person: key, system: 'Record', field: 'manual user', old: '', 'new': 'added (' + role + ', ' + school + ')' });
      Store.commit(tx);
      return { ok: true, txId: tx.id, key: key, person: ManualUsers.card(rec), message: 'Added to the user list as ' + key + ' (marked manual).' };
    });
  },

  /** @param {Object} p a People row @return {Object} the person as the page's lists carry them */
  card: function (p) {
    return { email: p.email, name: Views.plainName(p), role: p.role, grade: p.grade || '', school: p.school, secondId: p.secondId || '',
      suspended: false, transition: false, manual: true };
  },

  // --- the same person under two keys (m3, m4) ---------------------------------------------------------------------------------
  //
  // A person added by hand who later gets a Google account (m3), and a student whose Google address was renamed (m4: the old address leaves
  // the user list and a new one arrives), are each two keys for one person, with their devices, flags and hidden exceptions on the old key.
  // Audit offers to join them; joining is one transaction, "Join people", that moves everything to the account and has an Undo. Nothing
  // is ever joined by itself: a person decides (a wrong join would hand one student's device and flags to another).

  JOIN_ACTION: 'Join people',

  /** @return {string} a name for comparing two people: lower-case letters and digits only, first and last name together */
  nameKey_: function (p) { return (String((p && p.firstName) || '') + String((p && p.lastName) || '')).toLowerCase().replace(/[^a-z0-9]/g, ''); },

  /**
   * The accounts that might be the same person as `who` (a manual user's People row, or the Former_People row of an address that has gone).
   * The strongest way anything matched wins: the same Google account id (certain: Google keeps it when an address is renamed), else the same
   * student number, else the same name at the same school (the weakest: two students can share a name).
   * @param {{firstName: string, lastName: string, school: string, secondId: string, googleId: (string|undefined)}} who
   * @param {Object[]} accounts current People rows of Google accounts (no manual user, no suspended account)
   * @return {?{kind: string, accounts: Object[]}} kind is 'google', 'number' or 'name'; null when nothing matched
   */
  match_: function (who, accounts) {
    var gid = String(who.googleId || ''), num = String(who.secondId || ''), key = ManualUsers.nameKey_(who);
    var by = function (pick) { return accounts.filter(pick); };
    var hit = gid ? by(function (a) { return a.googleId === gid; }) : [];
    if (hit.length) return { kind: 'google', accounts: hit };
    hit = num ? by(function (a) { return a.secondId === num; }) : [];
    if (hit.length) return { kind: 'number', accounts: hit };
    hit = key.length >= 4 ? by(function (a) { return ManualUsers.nameKey_(a) === key && String(a.school || '') === String(who.school || ''); }) : [];
    return hit.length ? { kind: 'name', accounts: hit } : null;
  },

  /** @return {boolean} whether an Audit_Hidden finding id is a per-person exception for this key ("person:<check>:<key>") */
  personHide_: function (findingId, key) {
    var id = String(findingId || '');
    return /^person:/.test(id) && id.slice(-(key.length + 1)) === ':' + key;
  },

  /**
   * What a key holds that a join would move.
   * @param {string} key @param {Object[]} devices Devices rows @param {Object[]=} flagRows @param {Object[]=} hiddenRows
   * @return {{devices: Object[], flags: Object[], hides: Object[]}}
   */
  holds_: function (key, devices, flagRows, hiddenRows) {
    return {
      devices: devices.filter(function (d) { return d.person === key; }),
      flags: (flagRows || Flags.rows()).filter(function (r) { return r.person === key; }),
      hides: (hiddenRows || Store.read('Audit_Hidden')).filter(function (h) { return ManualUsers.personHide_(h.findingId, key); })
    };
  },

  /**
   * Moves everything one key holds to a Google account, in one transaction "Join people" (any technician): its devices (the assigned user, and
   * Google Admin's annotated user text follows as for any assign), its flags, and its per-person hidden exceptions; the Log keeps a "joined from"
   * entry on the account's own history, and the person page reads the old key's history with it. The old key's row stays (a manual user is
   * removed by an admin from their page): it holds nothing now. The Undo puts all of it back.
   * @param {{email: string}} tech
   * @param {string} from a manual user's key, or an address that has gone from the user list
   * @param {string} to the email of a current Google account (not suspended)
   * @return {{ok: boolean, txId: ?string, message: string}}
   */
  join: function (tech, from, to) {
    from = Actions.email(from);
    to = Actions.email(to);
    if (!from || !to || from === to) throw Debug.userError('Pick two different people.');
    var moveHeld = null;
    var res = Actions.run(tech, ManualUsers.JOIN_ACTION, null, function (ctx) {
      var people = Views.byKey(Store.read('People'), 'email');
      var target = people[to], source = people[from];
      if (!target || Core.isManual(target)) return { ok: false, message: to + ' is not a Google account in the user list, so nothing can be joined to it.' };
      if (Core.hasLeft(target)) return { ok: false, message: 'That account is suspended (' + to + '): nothing is given to a person who has left.' };
      if (source && !Core.isManual(source)) return { ok: false, message: from + ' is still a Google account of its own. Only a person added by hand, or an address that has gone, can be joined to another.' };
      var held = ManualUsers.holds_(from, ctx.devices);
      if (!held.devices.length && !held.flags.length && !held.hides.length) return { ok: false, message: 'Nothing is left to move: ' + from + ' holds no device, flag or hidden exception.' };
      if (held.flags.length && target.role !== 'student') return { ok: false, message: 'Flags are for students: ' + to + ' is staff, so ' + from + '\u2019s flags cannot move to them.' };
      var changes = held.devices.map(function (d) { return { before: d, after: Object.assign(Actions.copy(d), { person: to }) }; });
      moveHeld = held;
      return changes;
    }, function (tx) { return moveHeld ? ManualUsers.moveRecords_(tx, from, to, moveHeld) > 0 : false; });
    if (res && res.ok !== false) res.message = (res.message ? res.message + ' ' : '') + 'Joined: their devices, flags and hidden exceptions are with ' + to + ' now.' + (Core.isManualKey(from) ? ' One Undo puts them back.' : '');
    return res;
  },

  // The flags and hidden exceptions of a join, inside its transaction. A flag the account already carries is dropped from the old key (the
  // Log keeps it, with its note, so Undo can put it back). Returns how many rows changed.
  moveRecords_: function (tx, from, to, held) {
    var n = 0, tflags = {}, thides = {};
    Flags.rows().forEach(function (r) { if (r.person === to) tflags[r.flag.toLowerCase()] = true; });
    Store.read('Audit_Hidden').forEach(function (h) { thides[h.findingId] = true; });
    tx.log({ person: to, system: 'Record', field: 'joined from', old: from, 'new': to });
    held.flags.forEach(function (r) {
      if (tflags[r.flag.toLowerCase()]) tx.del('Person_Flags', r._row);
      else tx.update('Person_Flags', r._row, Object.assign({}, r, { person: to }));
      tx.log({ person: from, system: 'Record', field: 'flag', old: r.flag, 'new': '' });
      if (r.note) tx.log({ person: from, system: 'Record', field: 'flag note (' + r.flag + ')', old: r.note, 'new': '' });
      if (!tflags[r.flag.toLowerCase()]) tx.log({ person: to, system: 'Record', field: 'flag', old: '', 'new': r.flag });
      n++;
    });
    held.hides.forEach(function (h) {
      var id = String(h.findingId).slice(0, -from.length) + to;
      if (thides[id]) tx.del('Audit_Hidden', h._row);
      else tx.update('Audit_Hidden', h._row, Object.assign({}, h, { findingId: id }));
      tx.log({ person: to, system: 'Record', field: 'hidden exception', old: h.findingId, 'new': thides[id] ? '' : id });
      n++;
    });
    return n;
  },

  /**
   * What the Undo of a "Join people" transaction puts back besides the devices, from the transaction's Log rows and the records as they are now.
   * @param {Object[]} txRows the transaction's Log rows
   * @return {?{from: string, to: string, back: Array, skipped: Array}} null for any other transaction
   */
  undoJoin_: function (txRows) {
    var first = txRows[0];
    if (!first || String(first.action) !== ManualUsers.JOIN_ACTION) return null;
    var join = txRows.filter(function (r) { return r.field === 'joined from'; })[0];
    if (!join) return null;
    var from = join.old, to = join['new'], back = [], skipped = [];
    var flagRows = Flags.rows(), hiddenRows = Store.read('Audit_Hidden');
    var notes = {};
    txRows.forEach(function (r) { var m = /^flag note \((.+)\)$/.exec(r.field); if (m && r.person === from) notes[m[1]] = r.old; });
    var moved = {};
    txRows.forEach(function (r) { if (r.field === 'flag' && r.person === to && r['new']) moved[r['new']] = true; });
    txRows.forEach(function (r) {
      if (r.field === 'flag' && r.person === from && r.old) {
        var name = r.old;
        if (moved[name]) {
          var row = flagRows.filter(function (x) { return x.person === to && x.flag === name; })[0];
          if (row) back.push({ kind: 'flagMove', row: row, flag: name, text: name + ' flag: back on ' + from });
          else skipped.push({ text: name + ' stays off: it was cleared since.' });
        } else back.push({ kind: 'flagRestore', flag: name, note: notes[name] || '', text: name + ' flag: back on ' + from + ' (the account already carried it, so it was dropped)' });
      }
      if (r.field === 'hidden exception' && r['new']) {
        var h = hiddenRows.filter(function (x) { return x.findingId === r['new']; })[0];
        if (h) back.push({ kind: 'hide', row: h, old: r.old, text: 'Hidden exception: back on ' + from });
        else skipped.push({ text: 'A hidden exception stays as it is: it was changed since.' });
      }
    });
    return { from: from, to: to, back: back, skipped: skipped };
  },

  /** Applies undoJoin_'s plan inside the Undo's transaction. Returns how many rows changed. */
  undoRecords_: function (tx, plan, techEmail) {
    var n = 0;
    plan.back.forEach(function (b) {
      if (b.kind === 'flagMove') {
        tx.update('Person_Flags', b.row._row, Object.assign({}, b.row, { person: plan.from }));
        tx.log({ person: plan.to, system: 'Record', field: 'flag', old: b.flag, 'new': '' });
        tx.log({ person: plan.from, system: 'Record', field: 'flag', old: '', 'new': b.flag });
      } else if (b.kind === 'flagRestore') {
        tx.append('Person_Flags', { person: plan.from, flag: b.flag, note: b.note, setBy: techEmail, setAt: tx.when });
        tx.log({ person: plan.from, system: 'Record', field: 'flag', old: '', 'new': b.flag });
      } else if (b.kind === 'hide') {
        tx.update('Audit_Hidden', b.row._row, Object.assign({}, b.row, { findingId: b.old }));
        tx.log({ person: plan.to, system: 'Record', field: 'hidden exception', old: b.row.findingId, 'new': b.old });
      }
      n++;
    });
    return n;
  },

  /**
   * Removes a manual user (admins only; the entry point is an admin gate). Refused while any device is assigned to them. Their
   * flags go with them; the row moves to Former_People so history still reads. One transaction in the Log.
   * @param {{email: string}} admin @param {string} key
   * @return {{ok: boolean, txId: string, message: string}}
   */
  remove: function (admin, key) {
    key = Actions.email(key);
    return Store.withLock(function () {
      var row = Store.read('People').filter(function (p) { return p.email === key; })[0];
      if (!row || !Core.isManual(row)) throw Debug.userError('Only a person added by hand can be removed here.');
      var held = Store.read('Devices').filter(function (d) { return d.person === key; }).length;
      if (held) throw Debug.userError('This person still holds ' + (held === 1 ? 'a device' : held + ' devices') + '. Unassign ' + (held === 1 ? 'it' : 'them') + ' first, then remove the person.');
      var tx = Store.tx(admin.email, 'Remove manual user');
      tx.del('People', row._row);
      if (!Views.byKey(Views.formerRows(), 'email')[key]) {
        tx.append('Former_People', { email: key, firstName: row.firstName, lastName: row.lastName, role: row.role, school: row.school, grade: '', removed: today_() });
      }
      Flags.rows().filter(function (r) { return r.person === key; }).forEach(function (r) {
        tx.del('Person_Flags', r._row);
        tx.log({ person: key, system: 'Record', field: 'flag', old: r.flag, 'new': '' });
      });
      tx.log({ person: key, system: 'Record', field: 'manual user', old: 'added', 'new': 'removed' });
      Store.commit(tx);
      return { ok: true, txId: tx.id, message: 'Removed. Their name stays in the history as a former user.' };
    });
  }
};
