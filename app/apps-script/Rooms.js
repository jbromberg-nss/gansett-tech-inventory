// Rooms: a list of rooms for each school, so a technician picks a room instead of typing it (ADR-0005 rule 6; owner request 2026-12-28).
//
// An admin keeps the list for each school in Management → Rooms: add one, paste many, rename, take one off the list. The lists live in
// the `Rooms` tab of the master record (School, Room, In_Use), so every archive copies them. A school with no room in use has no list:
// its rooms are free text, exactly as before, and a copy set up before the tab existed works the same way until an admin saves a list.
//
// What a list changes:
//  - Where a technician sets a room (Edit room, Add, Change role, Fill in, a Bulk Change room, an import row), a school that has a list
//    takes only a room from it (typed in any case: the list's spelling is stored). Anything else is refused and says an admin can add it.
//  - A device that already holds a room the list does not have keeps it: nothing is rewritten, and Audit lists those devices, one finding
//    for each school (`roomOffList`). A change that leaves such a room as it is never refuses; one that moves a device needing a room to
//    another school with a list asks for a room there (`needRoom` with the school).
//  - Every list change is a transaction in the Log ("Rooms at NPS", Record rows with no serial) and has an Undo, like the flags
//    (Flags.js): planned from the Log rows and the list as it is now, it leaves alone what was changed since and is refused whole when
//    it would break a rule (a name that is on the list again). Renaming a room offers to change the devices that hold it in the same
//    transaction, following the rules for changes to many devices (ADR-0005 rules 18 and 90): one Undo, a copy of the master record
//    before and after, runs of 300, Google Admin catching up in the background above the District setting.
//  - AI-safe files keep a room only when it is on its school's list and reads as a room code (Core.roomLooksLikeCode); every other
//    room shows only its shape, since a person may type a teacher's name into one (ADR-0005 rule 24).
// A room is kept in the master record only: it is never an annotated field in Google Admin (its history line in the notes is the only
// place a room name reaches Google Admin).

var Rooms = {
  NAME_MAX: 60,
  PASTE_MAX: 500,
  LIST_MAX: 1000,
  // The Log fields of a list change (system Record, no serial), what Undo reads back.
  FIELDS: { 'room added': 1, 'room back on the list': 1, 'room taken off': 1, 'room renamed': 1 },

  // --- reading ---------------------------------------------------------------------------------------------------

  // Rooms rows. A copy set up before the tab existed has no lists yet (the tab is made by setupSheet or by the first save); only that
  // missing tab reads as "no rows", every other failure is the caller's.
  rows: function () {
    try { return Store.read('Rooms'); } catch (e) {
      if (e && e.name === 'UserError' && /no Rooms tab/.test(String(e.message))) return [];
      throw e;
    }
  },

  // One name as stored: one line, runs of spaces made one, trimmed. Longer than NAME_MAX is the caller's refusal.
  clean: function (name) {
    return String(name == null ? '' : name).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  },

  // Natural order: Room 2 before Room 10.
  compare: function (a, b) {
    var x = String(a).toLowerCase().match(/\d+|\D+/g) || [], y = String(b).toLowerCase().match(/\d+|\D+/g) || [];
    for (var i = 0; ; i++) {
      var p = x[i], q = y[i];
      if (p === undefined) return q === undefined ? 0 : -1;
      if (q === undefined) return 1;
      if (/^\d/.test(p) && /^\d/.test(q)) { var d = Number(p) - Number(q); if (d) return d; }
      else if (p !== q) return p < q ? -1 : 1;
    }
  },

  // { school: { key: the list's spelling } } for each existing school that has at least one room in use: the schools that have a list.
  index: function () {
    var by = {};
    Rooms.rows().forEach(function (r) {
      var k = Core.roomKey(r.room);
      if (!k || r.inUse === 'no' || Core.SCHOOLS.indexOf(r.school) < 0) return;
      (by[r.school] = by[r.school] || {})[k] = r.room;
    });
    return by;
  },

  names_: function (list) { return Object.keys(list || {}).map(function (k) { return list[k]; }).sort(Rooms.compare); },

  // { school: ['Room 101', ...] } for the schools that have a list (the page's pickers).
  lists: function (idx) {
    idx = idx || Rooms.index();
    var out = {};
    Object.keys(idx).forEach(function (s) { out[s] = Rooms.names_(idx[s]); });
    return out;
  },

  // { school: { key: 1 } } for AI-safe files: which rooms a school's list has (Plan.aiSafeTable keeps one only when it reads as a code).
  keys: function (idx) {
    idx = idx || Rooms.index();
    var out = {};
    Object.keys(idx).forEach(function (s) { out[s] = {}; Object.keys(idx[s]).forEach(function (k) { out[s][k] = 1; }); });
    return out;
  },

  hasList: function (school, idx) { return !!(idx || Rooms.index())[school]; },

  // --- the rule on every path that sets a room ------------------------------------------------------------------

  // A refusal for a room the school's list does not have: nothing is written, and the page can offer an admin "Add it to the list".
  refusal: function (school, room, idx) {
    idx = idx || Rooms.index();
    var sc = Schools.list().filter(function (s) { return s.code === school; })[0];
    return { ok: false, roomNotListed: { school: school, room: room, schoolName: sc ? sc.name : school }, roomList: Rooms.names_(idx[school]),
      message: '\u201c' + room + '\u201d is not on ' + school + '\u2019s list of rooms, so nothing was written. Pick a room from the list. An admin can add it under Management \u2192 Rooms.' };
  },

  // A device that needs a room moves to a school with a list and holds none the list has: the page asks for one there.
  needAt: function (school, why, room, idx) {
    idx = idx || Rooms.index();
    return { ok: false, needRoom: true, why: why, school: school, roomList: Rooms.names_(idx[school]),
      message: 'Pick a room at ' + school + '. A ' + why + ' needs one, and ' + (room ? '\u201c' + room + '\u201d is not on ' + school + '\u2019s list of rooms.' : 'it has none.') };
  },

  /**
   * The room rule for a change that builds `after`, a device record with its school and room. May set after.room to the list's spelling.
   * - a room this change sets (it is not the one the device holds, as typed) must be on the school's list, when the school has one;
   * - a room the device already holds is never refused or rewritten, so an unrelated edit goes through and nothing it holds is rewritten;
   * - a device that needs a room (`why`) and moves to another school with a list must hold a room that list has: the page asks.
   * @param {?Object} d the device as it was (null for a new one) @param {Object} after the record being built
   * @param {string|function(): string} why Core.roomWhy's answer for `after` ('kiosk', 'equipment', 'desktop' or ''), or a function giving it
   * @param {Object=} idx Rooms.index(), when the caller has it already
   * @return {?Object} null when the change may go ahead, else a refusal to return from the plan
   */
  settle: function (d, after, why, idx) {
    idx = idx || Rooms.index();
    var list = idx[after.school], text = Core.cleanRoom(after.room);
    if (!list || !text) return null;
    var held = d && text === d.room;
    var hit = list[Core.roomKey(text)];
    if (hit) { if (!held) after.room = hit; return null; }
    if (!held) return Rooms.refusal(after.school, text, idx);
    var need = d.school !== after.school ? (typeof why === 'function' ? why() : why) : '';
    return need ? Rooms.needAt(after.school, need, text, idx) : null;
  },

  /** @return {{ok: boolean, room: string}} a room as the school's list would take it ("room 204" becomes "Room 204"); ok is false for one it has not got */
  verdict: function (school, room, idx) {
    var text = Core.cleanRoom(room);
    var list = (idx || Rooms.index())[school];
    if (!text || !list) return { ok: true, room: text };
    var hit = list[Core.roomKey(text)];
    return hit ? { ok: true, room: hit } : { ok: false, room: text };
  },

  // Devices holding a room their school's list does not have: { school: { key: { room, serials } } }. Only schools with a list.
  offList: function (devices, idx) {
    idx = idx || Rooms.index();
    var out = {};
    (devices || []).forEach(function (d) {
      var list = idx[d.school], text = Core.cleanRoom(d.room), k = Core.roomKey(text);
      if (!list || !k || list[k] || d.role === 'assigned') return; // an assigned device has no room: never named here
      var g = out[d.school] = out[d.school] || {};
      (g[k] = g[k] || { room: text, serials: [] }).serials.push(d.serial);
    });
    return out;
  },

  // Groups of names that look like one room ("Rm 204", "204", "Room 204"): [[names...], ...]. Pointed out, never merged.
  nearGroups: function (names) {
    var by = {}, order = [];
    names.forEach(function (n) {
      var k = Core.roomNearKey(n);
      if (!k) return;
      if (!by[k]) { by[k] = []; order.push(k); }
      if (by[k].indexOf(n) < 0) by[k].push(n);
    });
    return order.map(function (k) { return by[k]; }).filter(function (g) { return g.length > 1; });
  },

  // --- what the Management page shows -----------------------------------------------------------------------------

  // One school's list with a device count for each room, and every school with its counts. `school` is the code the page has open.
  state: function (school) {
    var schools = Schools.list(), idx = Rooms.index(), rows = Rooms.rows(), devices = Store.read('Devices');
    var off = Rooms.offList(devices, idx);
    var open = schools.filter(function (s) { return s.code === school; })[0] || schools[0];
    var out = { schools: schools.map(function (s) {
      var mine = rows.filter(function (r) { return r.school === s.code; });
      var count = 0; Object.keys(off[s.code] || {}).forEach(function (k) { count += off[s.code][k].serials.length; });
      return { code: s.code, name: s.name, inUse: mine.filter(function (r) { return r.inUse !== 'no'; }).length, retired: mine.filter(function (r) { return r.inUse === 'no'; }).length, offList: count };
    }), school: open ? open.code : '', rooms: [], near: [], max: Rooms.NAME_MAX, lists: Rooms.lists(idx) };
    if (!open) return out;
    var held = {};
    devices.forEach(function (d) { if (d.school === open.code && d.role !== 'assigned') { var k = Core.roomKey(d.room); if (k) held[k] = (held[k] || 0) + 1; } });
    out.rooms = rows.filter(function (r) { return r.school === open.code && Core.roomKey(r.room); })
      .map(function (r) { return { room: r.room, inUse: r.inUse !== 'no', devices: held[Core.roomKey(r.room)] || 0 }; })
      .sort(function (a, b) { return Rooms.compare(a.room, b.room); });
    out.near = Rooms.nearGroups(out.rooms.filter(function (r) { return r.inUse; }).map(function (r) { return r.room; }));
    return out;
  },

  /**
   * "Fill the list from the rooms already on this school's devices": every room a device at the school holds that the list does not
   * have, for the admin to review before anything is saved. Spellings of one room (case, spaces) are counted together under the most
   * common one. Near-duplicates ("Rm 204" and "204", or a room that looks like one already on the list) are pointed out in `near` and
   * start unticked (all but the commonest of a group), never merged: the admin ticks, edits or leaves them.
   * @param {string} school
   * @return {{school: string, candidates: Array<{room: string, devices: number, near: string[], ticked: boolean}>}}
   */
  fromDevices: function (school) {
    school = Rooms.school_(school);
    var idx = Rooms.index(), list = idx[school] || {};
    var by = {};
    Store.read('Devices').forEach(function (d) {
      var text = Rooms.clean(d.room), k = Core.roomKey(text);
      if (d.school !== school || d.role === 'assigned' || !k || list[k] || text.length > Rooms.NAME_MAX) return;
      var g = by[k] = by[k] || { spellings: {}, devices: 0 };
      g.devices++; g.spellings[text] = (g.spellings[text] || 0) + 1;
    });
    var found = Object.keys(by).map(function (k) {
      var sp = by[k].spellings, best = Object.keys(sp).sort(function (a, b) { return sp[b] - sp[a] || Rooms.compare(a, b); })[0];
      return { room: best, devices: by[k].devices };
    }).sort(function (a, b) { return Rooms.compare(a.room, b.room); });
    var onList = Rooms.names_(list);
    var groups = {};
    found.forEach(function (c) { var nk = Core.roomNearKey(c.room); if (nk) (groups[nk] = groups[nk] || []).push(c); });
    found.forEach(function (c) {
      var nk = Core.roomNearKey(c.room), mates = (groups[nk] || []).filter(function (x) { return x !== c; });
      var listed = onList.filter(function (n) { return Core.roomNearKey(n) === nk; });
      c.near = mates.map(function (x) { return x.room; }).concat(listed);
      var first = (groups[nk] || []).slice().sort(function (a, b) { return b.devices - a.devices || Rooms.compare(a.room, b.room); })[0];
      c.ticked = !listed.length && first === c;
    });
    return { school: school, candidates: found };
  },

  // --- writing: the plan, then the commit -------------------------------------------------------------------------

  /** @return {string} the school code, upper-cased; a user error for one that does not exist */
  school_: function (code) {
    var s = String(code == null ? '' : code).trim().toUpperCase();
    if (Core.SCHOOLS.indexOf(s) < 0) throw Debug.userError('No such school.');
    return s;
  },

  // Names from a pasted text (one per line) or a list: cleaned, no blanks, no repeats (case and spaces do not matter).
  names: function (x) {
    var seen = {}, out = [];
    (Array.isArray(x) ? x : [x]).forEach(function (part) {
      String(part == null ? '' : part).split(/[\r\n]+/).forEach(function (line) {
        var n = Rooms.clean(line), k = Core.roomKey(n);
        if (k && !seen[k]) { seen[k] = true; out.push(n); }
      });
    });
    return out;
  },

  // What the page sends, as plain data: { add: [names], back: [names], off: [names], rename: [{ from, to, devices }] }.
  input_: function (changes) {
    changes = changes && typeof changes === 'object' ? changes : {};
    var ren = (Array.isArray(changes.rename) ? changes.rename : []).slice(0, Rooms.PASTE_MAX).map(function (r) {
      return { from: Rooms.clean(r && r.from), to: Rooms.clean(r && r.to), devices: !!(r && r.devices) };
    }).filter(function (r) { return r.from; });
    var out = { add: Rooms.names(changes.add), back: Rooms.names(changes.back), off: Rooms.names(changes.off), rename: ren };
    if (out.add.length > Rooms.PASTE_MAX) throw Debug.userError('Add up to ' + Rooms.PASTE_MAX + ' rooms at a time.');
    return out;
  },

  /**
   * What a save would do, from the list and the devices as they are now. Pure but for reading Rooms and Devices.
   *   ops      what changes in the list, in order: { kind: 'add'|'back'|'off'|'rename'|'merge', room, from?, to?, row?, toRow? }
   *   moves    the devices a rename changes too: [{ serial, from, to }] (only for a rename the admin ticked)
   *   renames  every rename with how many devices hold the room: [{ from, to, devices, merge }] (the preview offers the box)
   *   notes    things to say that stop nothing: near-duplicates, a name already there
   *   problems what refuses the save, in plain words
   * @param {string} school @param {Object} input Rooms.input_'s answer @param {Object[]=} devices the record's devices (read when absent)
   */
  plan_: function (school, input, devices) {
    var rows = Rooms.rows().filter(function (r) { return r.school === school && Core.roomKey(r.room); });
    var byKey = {};
    rows.forEach(function (r) { byKey[Core.roomKey(r.room)] = r; });
    var plan = { school: school, ops: [], moves: [], renames: [], notes: [], problems: [] };
    var touched = {};
    function touch(name) {
      var k = Core.roomKey(name);
      if (touched[k]) { plan.problems.push('\u201c' + name + '\u201d is in this save twice. Make one change to a room at a time.'); return false; }
      touched[k] = true; return true;
    }
    function long_(name) {
      if (name.length > Rooms.NAME_MAX) { plan.problems.push('A room name is up to ' + Rooms.NAME_MAX + ' characters: \u201c' + name.slice(0, 20) + '\u2026\u201d is ' + name.length + '.'); return true; }
      return false;
    }
    input.add.forEach(function (name) {
      if (long_(name) || !touch(name)) return;
      var r = byKey[Core.roomKey(name)];
      if (!r) plan.ops.push({ kind: 'add', room: name });
      else if (r.inUse === 'no') plan.ops.push({ kind: 'back', room: r.room, row: r });
      else plan.notes.push('\u201c' + r.room + '\u201d is on the list already.');
    });
    input.back.forEach(function (name) {
      if (!touch(name)) return;
      var r = byKey[Core.roomKey(name)];
      if (r && r.inUse === 'no') plan.ops.push({ kind: 'back', room: r.room, row: r });
      else plan.notes.push('\u201c' + name + '\u201d is not off the list.');
    });
    input.off.forEach(function (name) {
      if (!touch(name)) return;
      var r = byKey[Core.roomKey(name)];
      if (r && r.inUse !== 'no') plan.ops.push({ kind: 'off', room: r.room, row: r });
      else plan.notes.push('\u201c' + name + '\u201d is not on the list.');
    });
    var held = null;
    function holders(name) {
      if (!held) held = (devices || Store.read('Devices')).filter(function (d) { return d.school === school && d.role !== 'assigned'; });
      var k = Core.roomKey(name);
      return held.filter(function (d) { return Core.roomKey(d.room) === k; });
    }
    input.rename.forEach(function (rn) {
      var fr = byKey[Core.roomKey(rn.from)];
      if (!fr || fr.inUse === 'no') { plan.problems.push('\u201c' + rn.from + '\u201d is not on the list any more. Look at the list again.'); return; }
      if (!rn.to) { plan.problems.push('Type the new name for \u201c' + fr.room + '\u201d.'); return; }
      if (long_(rn.to)) return;
      if (rn.to === fr.room) return;
      var sameKey = Core.roomKey(rn.to) === Core.roomKey(fr.room), other = byKey[Core.roomKey(rn.to)];
      if (!touch(fr.room) || (!sameKey && !touch(rn.to))) return;
      var mine = holders(fr.room), op;
      if (other && !sameKey) {
        // The new name is another room already on the list (or one taken off): the two become one. Nothing is merged by itself:
        // this is the admin's own rename, and the devices that hold the old name may go to the other one.
        op = { kind: 'merge', from: fr.room, room: other.room, row: fr, toRow: other };
        plan.ops.push(op);
        if (other.inUse === 'no') plan.ops.push({ kind: 'back', room: other.room, row: other });
        plan.renames.push({ from: fr.room, to: other.room, devices: mine.length, merge: true });
        if (rn.devices) mine.forEach(function (d) { plan.moves.push({ serial: d.serial, from: fr.room, to: other.room }); });
      } else {
        plan.ops.push({ kind: 'rename', from: fr.room, to: rn.to, row: fr });
        plan.renames.push({ from: fr.room, to: rn.to, devices: mine.length, merge: false });
        if (rn.devices) mine.forEach(function (d) { plan.moves.push({ serial: d.serial, from: fr.room, to: rn.to }); });
      }
    });
    // The list after this save: its size, and the rooms that look alike (pointed out, never merged).
    var after = {};
    rows.forEach(function (r) { if (r.inUse !== 'no') after[Core.roomKey(r.room)] = r.room; });
    plan.ops.forEach(function (op) {
      if (op.kind === 'add') after[Core.roomKey(op.room)] = op.room;
      else if (op.kind === 'back') after[Core.roomKey(op.room)] = op.room;
      else if (op.kind === 'off' || op.kind === 'merge') delete after[Core.roomKey(op.kind === 'off' ? op.room : op.from)];
      else if (op.kind === 'rename') { delete after[Core.roomKey(op.from)]; after[Core.roomKey(op.to)] = op.to; }
    });
    var count = Object.keys(after).length, newer = {};
    plan.ops.forEach(function (op) { if (op.kind === 'add' || op.kind === 'back') newer[op.room] = true; else if (op.kind === 'rename') newer[op.to] = true; });
    if (rows.length + plan.ops.filter(function (o) { return o.kind === 'add'; }).length > Rooms.LIST_MAX) plan.problems.push('A school keeps up to ' + Rooms.LIST_MAX + ' rooms.');
    Rooms.nearGroups(Rooms.names_(after)).forEach(function (g) {
      if (g.some(function (n) { return newer[n]; })) plan.notes.push(g.map(function (n) { return '\u201c' + n + '\u201d'; }).join(' and ') + ' look like one room. Both stay on the list: if they are the same, rename one to the other to join them.');
    });
    plan.count = count;
    return plan;
  },

  // One line of the preview or the Log for each op.
  line_: function (op, plan) {
    var n = function (from) { var r = plan.renames.filter(function (x) { return x.from === from; })[0]; return r ? r.devices : 0; };
    if (op.kind === 'add') return 'Add \u201c' + op.room + '\u201d';
    if (op.kind === 'back') return 'Put \u201c' + op.room + '\u201d back on the list';
    if (op.kind === 'off') return 'Take \u201c' + op.room + '\u201d off the list';
    if (op.kind === 'merge') return 'Join \u201c' + op.from + '\u201d to \u201c' + op.room + '\u201d (\u201c' + op.from + '\u201d goes off the list' + (n(op.from) ? '; ' + n(op.from) + (n(op.from) === 1 ? ' device holds' : ' devices hold') + ' it' : '') + ')';
    return 'Rename \u201c' + op.from + '\u201d to \u201c' + op.to + '\u201d' + (n(op.from) ? ' (' + n(op.from) + (n(op.from) === 1 ? ' device holds' : ' devices hold') + ' it)' : '');
  },

  /**
   * What a save would do, for the confirm box. Writes nothing.
   * @param {string} school @param {Object} changes the page's draft
   * @return {{ok: boolean, school: string, lines: string[], renames: Array, devices: number, notes: string[], problems: string[], count: number}}
   */
  preview: function (school, changes) {
    school = Rooms.school_(school);
    var plan = Rooms.plan_(school, Rooms.input_(changes));
    // The preview offers every rename's devices: count them all, as the box defaults to ticked.
    var offered = 0; plan.renames.forEach(function (r) { offered += r.devices; });
    return { ok: !plan.problems.length, school: school, lines: plan.ops.map(function (o) { return Rooms.line_(o, plan); }), renames: plan.renames,
      devices: offered, notes: plan.notes, problems: plan.problems, count: plan.count, message: plan.problems[0] || '' };
  },

  // Writes the list rows and Log rows of a plan into a transaction. Returns whether it added anything.
  apply_: function (tx, school, plan) {
    var log = function (field, old, now) { tx.log({ system: 'Record', field: field, old: old, 'new': now }); };
    plan.ops.forEach(function (op) {
      if (op.kind === 'add') { tx.append('Rooms', { school: school, room: op.room, inUse: 'yes' }); log('room added', '', op.room); }
      else if (op.kind === 'back') { tx.update('Rooms', op.row._row, { school: school, room: op.row.room, inUse: 'yes' }); log('room back on the list', '', op.room); }
      else if (op.kind === 'off') { tx.update('Rooms', op.row._row, { school: school, room: op.row.room, inUse: 'no' }); log('room taken off', op.room, ''); }
      else if (op.kind === 'merge') { tx.update('Rooms', op.row._row, { school: school, room: op.row.room, inUse: 'no' }); log('room taken off', op.from, ''); }
      else { tx.update('Rooms', op.row._row, { school: school, room: op.to, inUse: 'yes' }); log('room renamed', op.from, op.to); }
    });
    return plan.ops.length > 0;
  },

  // The Rooms tab, made when a copy set up before it saves its first list (setupSheet makes it too). Inside the lock.
  ensureTab_: function () {
    if (Store.book().getSheetByName('Rooms')) return;
    Store.ensureTab_('Rooms');
    Store.forget();
  },

  // A refusal in the shape every Management save answers.
  refused_: function (plan) {
    return { ok: false, problems: plan.problems, message: plan.problems[0] || 'Nothing was saved.' };
  },

  // The page's answer after a save: the list as it is now, and the lists the pickers use.
  answer_: function (school, res) {
    res.state = Rooms.state(school);
    res.lists = res.state.lists;
    return res;
  },

  summary_: function (plan, moved) {
    var c = { add: 0, back: 0, off: 0, rename: 0, merge: 0 };
    plan.ops.forEach(function (o) { c[o.kind]++; });
    var parts = [];
    if (c.add) parts.push(c.add + (c.add === 1 ? ' room added' : ' rooms added'));
    if (c.back) parts.push(c.back + ' put back on the list');
    if (c.rename) parts.push(c.rename + (c.rename === 1 ? ' room renamed' : ' rooms renamed'));
    if (c.merge) parts.push(c.merge + (c.merge === 1 ? ' room joined to another' : ' rooms joined to others'));
    if (c.off) parts.push(c.off + ' taken off the list');
    return 'Saved: ' + parts.join(', ') + (moved ? '; ' + moved + (moved === 1 ? ' device changed too' : ' devices changed too') : '') + '.' + (plan.notes.length ? ' ' + plan.notes.join(' ') : '');
  },

  /**
   * Saves a school's list changes (admins only: the page function is gated). One transaction, "Rooms at <school>", with one Log row for each
   * change and an Undo. A rename the admin ticked also changes the devices that hold the room, in the same transaction, the way a Bulk
   * Change room does (Rooms.withDevices_).
   * @param {{email: string}} tech @param {string} school
   * @param {{add: ?(string|string[]), back: ?string[], off: ?string[], rename: ?Array<{from: string, to: string, devices: ?boolean}>}} changes
   * @return {{ok: boolean, txId: ?string, message: string, state: Object, lists: Object}}
   */
  save: function (tech, school, changes) {
    school = Rooms.school_(school);
    var input = Rooms.input_(changes);
    var peek = Rooms.plan_(school, input);
    if (peek.problems.length) return Rooms.refused_(peek);
    if (!peek.ops.length) return Rooms.answer_(school, { ok: true, txId: null, message: peek.notes.length ? 'Nothing changed. ' + peek.notes.join(' ') : 'Nothing changed.' });
    if (!peek.moves.length) {
      var done = Store.withLock(function () {
        var plan = Rooms.plan_(school, input);
        if (plan.problems.length) return Rooms.refused_(plan);
        if (!plan.ops.length) return { ok: true, txId: null, message: 'Nothing changed.' };
        if (plan.moves.length) return { replan: true }; // devices took the room since the preview: save through the path that changes them
        Rooms.ensureTab_();
        var tx = Store.tx(tech.email, 'Rooms at ' + school);
        Rooms.apply_(tx, school, plan);
        Store.commit(tx);
        return { ok: true, txId: tx.id, message: Rooms.summary_(plan, 0) };
      });
      if (!done.replan) return Rooms.answer_(school, done);
      peek = Rooms.plan_(school, input);
    }
    return Rooms.answer_(school, Rooms.withDevices_(tech, school, input, peek));
  },

  /**
   * A rename with its devices follows the rules for a change to many devices (ADR-0005 rules 18 and 90), the way Management → Bulk
   * actions → Change room does: one transaction, which also holds the list change, so one Undo takes both back; a copy of the master
   * record before and after (the Management → Archive settings); runs of Bulk.MAX devices, each its own transaction with its own Undo
   * (the list change is in the first); and Google Admin writes saved at once and caught up in the background above the "Big change from"
   * setting (Actions.run). A device changed since the preview (it no longer holds the old room) is left alone.
   * @param {{email: string}} tech @param {string} school @param {Object} input @param {Object} peek the plan made for the preview
   * @return {Object}
   */
  withDevices_: function (tech, school, input, peek) {
    var serials = peek.moves.map(function (m) { return m.serial; });
    var parts = [];
    for (var i = 0; i < serials.length; i += Bulk.MAX) parts.push(serials.slice(i, i + Bulk.MAX));
    var of = parts.length, base = 'Rooms at ' + school;
    var movesBy = {};
    peek.moves.forEach(function (m) { movesBy[m.serial] = m; });
    var first = null, ran = 0, changed = 0, last = null, held = null; // held: the plan made inside the first run's lock, which has the list rows
    for (var n = 1; n <= of; n++) {
      var part = parts[n - 1], mine = {};
      part.forEach(function (s) { mine[s] = true; });
      var res = Archive.around(tech, base, function () { return true; }, function () {
        return Actions.run(tech, base + (of > 1 ? ' (run ' + n + ' of ' + of + ')' : ''), null, function (ctx) {
          if (n === 1) {
            held = Rooms.plan_(school, input, ctx.devices);
            if (held.problems.length) return Rooms.refused_(held);
            if (!held.ops.length) return { ok: false, message: 'Nothing changed.' };
          }
          var out = [];
          part.forEach(function (serial) {
            var d = ctx.bySerial[serial], m = movesBy[serial];
            if (!d || d.school !== school || d.role === 'assigned' || Core.roomKey(d.room) !== Core.roomKey(m.from)) return;
            out.push({ before: d, after: Object.assign(Actions.copy(d), { room: m.to }) });
          });
          return out;
        }, n === 1 ? function (tx) { return Rooms.apply_(tx, school, held); } : null);
      }, of > 1 ? { before: n === 1, after: n === of } : null);
      if (!res || res.ok === false) {
        if (!ran) return res || { ok: false, message: 'Nothing was saved.' };
        return { ok: false, txId: first && first.txId, message: 'Run ' + (n - 1) + ' of ' + of + ' was saved and has its own Undo in the Log; run ' + n + ' was not (' + (res && res.message || 'it failed') + '). Save the same change again to finish the rest.' };
      }
      ran++;
      last = res;
      if (!first) first = res;
      changed += (res.devices || []).length;
    }
    var tail = /^Saved\.\s*(.+)$/.exec(String(last.message || ''));
    var rep = Object.assign({}, last, { txId: first.txId, parts: of });
    rep.message = Rooms.summary_(held || peek, changed) + (of > 1 ? ' Saved in ' + of + ' runs; each has its own Undo.' : '') + (tail ? ' ' + tail[1] : '');
    if (first.copies) rep.copies = first.copies;
    return rep;
  },

  /**
   * "Add it to the list" (admins only), right where a room was refused: one room, one transaction, the list's spelling answered.
   * @param {{email: string}} tech @param {string} school @param {string} room
   * @return {{ok: boolean, txId: ?string, message: string, room: string, state: Object, lists: Object}}
   */
  add: function (tech, school, room) {
    var res = Rooms.save(tech, school, { add: [room] });
    if (res.ok) res.room = Rooms.verdict(Rooms.school_(school), room).room;
    return res;
  },

  // --- Undo (rule 17), planned from the Log rows of the transaction, as Flags.js does -------------------------------

  /** @param {string} action a Log action @return {boolean} whether it is a list change or the Undo of one */
  isRoomsAction: function (action) { return /^(Undo )?Rooms at /.test(String(action || '')); },

  /**
   * What an Undo of this transaction's list part would do now, from its Log rows and the list as it stands. Null when the transaction
   * changed no list (an ordinary device change). Reads Rooms.
   *   back     what goes back: { kind: 'del'|'on'|'off'|'append'|'rename', row?, to?, drop?, text, log }
   *   skipped  what stays because it changed since: { text }
   *   refused  what would break a rule: { why, text } (the whole Undo is refused)
   * @param {Object[]} txRows the transaction's Log rows
   * @return {?{school: string, back: Object[], skipped: Object[], refused: Object[]}}
   */
  undoPlan_: function (txRows) {
    var mine = txRows.filter(function (r) { return r.system === 'Record' && !r.serial && !r.person && Rooms.FIELDS[r.field] === 1; });
    if (!mine.length) return null;
    var m = /^(?:Undo )?Rooms at ([A-Za-z0-9]+)/.exec(String(mine[0].action || ''));
    if (!m) return null;
    var school = m[1].toUpperCase();
    var rows = Rooms.rows().filter(function (r) { return r.school === school; });
    var by = {};
    rows.forEach(function (r) { by[Core.roomKey(r.room)] = r; });
    var plan = { school: school, back: [], skipped: [], refused: [] };
    var q = function (s) { return '\u201c' + s + '\u201d'; };
    mine.forEach(function (r) {
      var f = r.field, now = by[Core.roomKey(r['new'])], was = by[Core.roomKey(r.old)];
      if (f === 'room added') {
        if (now && now.inUse !== 'no') plan.back.push({ kind: 'del', row: now, text: q(r['new']) + ': taken off the list again', log: ['room taken off', r['new'], ''] });
        else plan.skipped.push({ text: q(r['new']) + ' stays as it is: it was taken off the list since.' });
      } else if (f === 'room back on the list') {
        if (now && now.inUse !== 'no') plan.back.push({ kind: 'off', row: now, text: q(r['new']) + ': taken off the list again', log: ['room taken off', r['new'], ''] });
        else plan.skipped.push({ text: q(r['new']) + ' stays as it is: it was taken off the list since.' });
      } else if (f === 'room taken off') {
        if (!was) plan.back.push({ kind: 'append', room: r.old, text: q(r.old) + ': back on the list', log: ['room back on the list', '', r.old] });
        else if (was.inUse === 'no') plan.back.push({ kind: 'on', row: was, text: q(r.old) + ': back on the list', log: ['room back on the list', '', r.old] });
        else plan.skipped.push({ text: q(r.old) + ' stays as it is: it was put back on the list since.' });
      } else {
        // renamed: the new name goes back to the old one
        if (!now || now.inUse === 'no' || now.room !== r['new']) plan.skipped.push({ text: q(r['new']) + ' stays as it is: it was renamed or taken off since.' });
        else if (was && was !== now && was.inUse !== 'no') plan.refused.push({ why: 'roomName', text: q(r.old) + ' is on ' + school + '\u2019s list again, so ' + q(r['new']) + ' cannot be renamed back to it. Fix first: take one of them off the list.' });
        else plan.back.push({ kind: 'rename', row: now, to: r.old, drop: was && was !== now ? was : null, text: q(r['new']) + ': renamed back to ' + q(r.old), log: ['room renamed', r['new'], r.old] });
      }
    });
    return plan;
  },

  /**
   * Adds the list part of an Undo to a transaction being built (the `extra` of Actions.run). Returns whether it added anything.
   * @param {Object} tx @param {Object} plan Rooms.undoPlan_'s answer
   */
  applyUndo_: function (tx, plan) {
    var school = plan.school, drops = {};
    plan.back.forEach(function (b) {
      if (b.kind === 'del') tx.del('Rooms', b.row._row);
      else if (b.kind === 'off') tx.update('Rooms', b.row._row, { school: school, room: b.row.room, inUse: 'no' });
      else if (b.kind === 'on') tx.update('Rooms', b.row._row, { school: school, room: b.row.room, inUse: 'yes' });
      else if (b.kind === 'append') tx.append('Rooms', { school: school, room: b.room, inUse: 'yes' });
      else {
        tx.update('Rooms', b.row._row, { school: school, room: b.to, inUse: 'yes' });
        if (b.drop && !drops[b.drop._row]) { drops[b.drop._row] = true; tx.del('Rooms', b.drop._row); } // the retired row of the old name is the one renamed back to
      }
      tx.log({ system: 'Record', field: b.log[0], old: b.log[1], 'new': b.log[2] });
    });
    return plan.back.length > 0;
  },

  // A transaction that changed a list and no device (a list-only save, or the Undo of one): its Undo is its own, like a flag's.
  listOnly_: function (txRows) {
    var first = txRows[0];
    return !!first && Rooms.isRoomsAction(first.action) && !txRows.some(function (r) { return r.serial; });
  },

  /**
   * Actions.undoPreview's answer for a list-only transaction (null for any other). `records` lists what goes back; `blocked` says why an
   * admin is needed (rule 89: undoing what an admin-only function wrote takes an admin).
   * @param {{email: string, admin: boolean}} tech @param {Object[]} txRows the transaction's Log rows
   */
  undoPreview: function (tech, txRows) {
    if (!Rooms.listOnly_(txRows)) return null;
    var first = txRows[0], plan = Rooms.undoPlan_(txRows) || { back: [], skipped: [], refused: [] };
    return {
      txId: first.txId, action: first.action, when: first.when, tech: first.tech,
      devices: [], knockOns: [], names: {}, refused: plan.refused, blocked: Actions.undoPermission_(tech, first.action, txRows, ''), gadminOnly: false, writesOn: Actions.writesOn(),
      records: plan.back.map(function (b) { return { text: b.text }; }), skippedRecords: plan.skipped.map(function (x) { return { text: x.text }; })
    };
  },

  /**
   * The list part of a transaction that changed devices too (a rename that changed the devices that hold it), added to the Actions.undoPreview
   * answer `res`: what goes back, what stays, what refuses the whole Undo. Not for the Undo of one device (the list is not that device's).
   * @param {Object} res @param {Object[]} txRows @param {string=} onlySerial @return {Object} res
   */
  mixIn_: function (res, txRows, onlySerial) {
    if (onlySerial || !Rooms.isRoomsAction(txRows[0].action)) return res;
    var plan = Rooms.undoPlan_(txRows);
    if (!plan) return res;
    res.records = plan.back.map(function (b) { return { text: b.text }; });
    res.skippedRecords = plan.skipped.map(function (x) { return { text: x.text }; });
    res.refused = (res.refused || []).concat(plan.refused);
    return res;
  },

  /**
   * The Undo of a list-only transaction (null for any other): a transaction of its own, "Undo Rooms at <school>", needing an admin.
   * @param {{email: string, admin: boolean}} tech @param {Object[]} txRows the transaction's Log rows
   * @return {?{ok: boolean, txId: ?string, message: string}}
   */
  undo: function (tech, txRows) {
    if (!Rooms.listOnly_(txRows)) return null;
    var first = txRows[0], denied = Actions.undoPermission_(tech, first.action, txRows, '');
    if (denied) return { ok: false, denied: true, message: denied };
    return Store.withLock(function () {
      var plan = Rooms.undoPlan_(txRows);
      if (!plan) return { ok: false, message: 'Nothing to undo.' };
      if (plan.refused.length) return { ok: false, refused: plan.refused, message: 'Nothing was undone, because putting this back would break a rule. ' + plan.refused.map(function (r) { return r.text; }).join(' ') };
      if (!plan.back.length) return { ok: false, message: 'Nothing to undo: every field has changed since.' + (plan.skipped.length ? ' ' + plan.skipped.map(function (x) { return x.text; }).join(' ') : '') };
      var tx = Store.tx(tech.email, 'Undo ' + String(first.action).replace(/^Undo /, ''));
      Rooms.applyUndo_(tx, plan);
      Store.commit(tx);
      return { ok: true, txId: tx.id, devices: [], message: 'Undone.' + (plan.skipped.length ? ' ' + plan.skipped.map(function (x) { return x.text; }).join(' ') : '') };
    });
  }
};
