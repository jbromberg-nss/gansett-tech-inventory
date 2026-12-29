// Management → Import → device assignments (T55, ADR-0005 rules 28 to 32): who has which device.
//
// Each row names a device (Serial) and a user (Email, ID or both) and may start with an Action:
//   assign    (the default when blank) only when the device has no user and the user has no device;
//             otherwise a conflict the review asks about
//   replace   the device goes to the user; the user's other devices become spares
//   add       the device goes to the user; the user keeps their other devices
//   unassign  the device becomes a spare; the user may be blank
//   skip      nothing happens
// A row the file cannot settle by itself becomes a problem row with `asks`, and the page fixes or skips
// it (rule 28). Rows are worked in file order against a copy of the record, so a later row sees what the
// earlier ones did: one user on several rows is allowed, and each extra device asks unless its action
// is `add` (rules 4 and 32). People is never changed (rule 3): a row's user is only looked up there.
//
// Each ask is { kind, text, ... } and is answered by a decision on the row (Import.cleanChoices_):
//   skip (any row)          nothing happens
//   action                  pick one of the five actions
//   user, former            pick another person (person)
//   mismatch                pick a candidate, or someone else (person)
//   confirm { key, button } ok[key]: suspended account, loaner/station/kiosk to personal, wrong user
//   schoolDiffers { from, to }  a student at another school: ok.move takes the device there, ok.school keeps it where it is (rule 69)
//   conflict                pick `replace` or `add` (action)
//   school, room            type it (school, room); a new serial is added at that school
//   dupe                    skip this row, or keep it instead of the first (keep)
var ImportAssign = {
  /**
   * @param {Object} f the file's user (ImportRoster.fileUser_)
   * @param {Object} ch this row's decisions
   * @param {{people: Object, byId: Object, former: Object}} env
   * @return {{person: ?Object, asks: Object[]}} the one person this row means, or why it is not settled
   */
  match_: function (f, ch, env) {
    var cand = function (p, how) { return Object.assign(ImportRoster.card_(p), { how: how }); };
    if (ch.person) {
      var picked = env.people[String(ch.person).toLowerCase()];
      return picked ? { person: picked, asks: [] } : { person: null, asks: [{ kind: 'user', text: 'That person is not in the user list.' }] };
    }
    var e = f.email, id = f.id;
    var byE = e ? env.people[e] || null : null;
    var byI = id ? env.byId[id] || [] : [];
    var who = e + (e && id ? ' and ' : '') + (id ? 'ID ' + id : '');
    if (!e && !id) return { person: null, asks: [{ kind: 'user', text: 'No user: the row has no email or ID.' }] };
    var person = null;
    if (e && !byE) {
      var gone = env.former[e];
      if (gone) return { person: null, asks: [{ kind: 'former', text: Views.plainName(gone) + ' has left the user list and cannot be assigned a device.', candidates: byI.map(function (p) { return cand(p, 'ID'); }) }] };
      if (byI.length) return { person: null, asks: [{ kind: 'mismatch', text: 'The email ' + e + ' is not in the user list, but the ID ' + id + ' is.', candidates: byI.map(function (p) { return cand(p, 'ID'); }) }] };
      return { person: null, asks: [{ kind: 'user', text: 'No user ' + who + ' in the user list.' }] };
    }
    if (byE) {
      // Both given and they disagree: show both people.
      if (id && byE.secondId && byE.secondId !== id) {
        var more = byI.filter(function (p) { return p.email !== byE.email; }).map(function (p) { return cand(p, 'ID'); });
        return { person: null, asks: [{ kind: 'mismatch', text: 'The email and the ID ' + (more.length ? 'point to different people.' : 'do not agree: the ID is not ' + Views.plainName(byE) + '\u2019s.'), candidates: [cand(byE, 'email')].concat(more) }] };
      }
      person = byE;
    } else if (byI.length === 1) person = byI[0];
    else if (byI.length > 1) return { person: null, asks: [{ kind: 'mismatch', text: 'The ID ' + id + ' is on several people in the user list.', candidates: byI.map(function (p) { return cand(p, 'ID'); }) }] };
    else return { person: null, asks: [{ kind: 'user', text: 'No user with ID ' + id + ' in the user list.' }] };
    // A name or grade in the file that differs from People: show both, the admin confirms the person.
    var why = [];
    if (f.name && ImportRoster.nameWords_(f.first, f.last) !== ImportRoster.nameWords_(person.firstName, person.lastName)) why.push('name');
    if (f.gradeKey && !ImportRoster.gradeAgrees_(f.gradeKey, person)) why.push('grade');
    if (why.length) return { person: null, asks: [{ kind: 'mismatch', text: 'The file\u2019s ' + why.join(' and ') + ' differs from the user list.', candidates: [cand(person, e ? 'email' : 'ID')] }] };
    return { person: person, asks: [] };
  },

  /**
   * @param {string} text the file
   * @param {Object} ctx Actions.context()
   * @param {Object} choices cleaned decisions
   * @return {Object} the review (Import.finish_), with `others`: how many other devices became spares
   */
  plan: function (text, ctx, choices) {
    var got = Import.records(text, 'assignments');
    if (got.missing.length) return { ok: false, message: 'The file needs ' + got.missing.join(' and ') + '.', unknown: got.unknown };
    if (got.records.length > Import.MAX_ROWS) return { ok: false, message: 'At most ' + Import.MAX_ROWS + ' rows a run; this file has ' + got.records.length + '. Split it.' };
    var env = { people: ctx.people, byId: ImportRoster.peopleById_(ctx.people), former: Views.formerMap() };
    var find = Views.finder(ctx.people);
    var nameOf = function (email) { return Views.displayName(find(email)) || email; };
    var deleted = Import.deletedBySerial_();
    var dupes = Import.dupeIndex_(got.records, choices);
    // The record as the rows so far leave it, and what each touched device is changing from and to.
    var work = {}, touched = {}, order = [], spared = {};
    ctx.devices.forEach(function (d) { work[d.serial] = d; });
    function put(serial, after, gone) {
      if (!touched[serial]) { touched[serial] = { before: ctx.bySerial[serial] || null, deleted: gone || null }; order.push(serial); }
      touched[serial].after = after;
      work[serial] = after;
    }
    // T57: the OU line for each device this row changes (the row's own, and the other devices a replace makes spares).
    var ouText = function (row) {
      var lines = [row.serial].concat(row.others).map(function (s) {
        var t = touched[s], note = t && Plan.ouNote(t.before, t.after, Actions.deviceKind(ctx, s));
        return note ? (s === row.serial ? '' : s + ': ') + note.text : '';
      }).filter(String);
      return lines.join('; ');
    };
    var roleWord = function (d) { return (d.role === 'assigned' ? 'an assigned device' : 'a ' + d.role) + (d.number ? ' ' + d.number : ''); };
    var asSpare = function (o) { return Object.assign(Actions.copy(o), { person: '', role: o.role === 'assigned' ? 'spare' : o.role }); };

    var rows = got.records.map(function (r) {
      var ch = Import.choice(choices, r.line);
      var ok = ch.ok || {};
      var serial = Actions.serial(r.serial || '');
      var fileAction = String(r.action || '').trim().toLowerCase();
      var action = ch.action ? String(ch.action).toLowerCase() : fileAction || 'assign';
      var f = ImportRoster.fileUser_(r);
      var out = { line: r.line, serial: serial, action: action, fileAction: fileAction, status: 'change', problem: '', asks: [], text: '',
        file: { email: f.email, id: f.id, name: f.name, grade: f.grade }, now: null, person: null, was: null, others: [] };
      function ask(a) { out.asks.push(a); if (!out.problem) out.problem = a.text; }
      function finish(status, text) {
        out.status = out.asks.length ? 'problem' : status;
        if (text) out.text = text;
        if (out.status === 'change' || out.status === 'new' || out.status === 'undelete') out.ou = ouText(out);
        return out;
      }

      if (ch.skip) return finish('skipped', 'Skipped on this page.');
      if (!/^[A-Z0-9-]{4,30}$/.test(serial)) { ask({ kind: 'skip', text: 'The serial must be 4 to 30 letters, digits or dashes.' }); return finish(); }
      if (Import.ACTIONS.indexOf(action) < 0) { ask({ kind: 'action', text: 'Action must be ' + Import.ACTIONS.join(', ') + '.' }); return finish(); }
      if (action === 'skip') return finish('skipped', 'Skipped: the file says skip.');
      var held = Import.dupe_(serial, r.line, dupes.first, dupes.keep);
      if (held && held.skipped) return finish('skipped', held.skipped);
      if (held) { ask(held.ask); return finish(); }

      // The device: in the record, deleted (one group on the page, tick to undelete), or new.
      var d = work[serial] || null, adding = false, gone = null;
      if (!d && deleted[serial]) {
        var a = deleted[serial];
        out.deleted = { when: a.deleted, reason: a.reason, by: a.deletedBy, school: a.school, role: a.role };
        if (!ch.undelete) return finish('deleted', 'Deleted before: stays deleted unless you tick it.');
        gone = a;
        d = Import.undeletedRecord_(a);
      }
      if (!d) {
        if (action === 'unassign') return finish('same', 'Not in the record: nothing to unassign.');
        adding = true;
        var schoolText = 'school' in ch ? ch.school : r.school;
        var school = Core.SCHOOLS.filter(function (s) { return s.toLowerCase() === String(schoolText || '').toLowerCase(); })[0] || '';
        if (!school) ask({ kind: 'school', text: 'Not in the record. Pick the school to add it at, or skip the row.' });
        d = { serial: serial, school: school, role: 'assigned', number: '', person: '', room: Core.cleanRoom('room' in ch ? ch.room : r.room),
          model: String(r.model || '').slice(0, 80), notes: '', warrantyEnd: '', mac: '', updated: '' };
        // A new device comes in assigned, and an assigned device has no room (owner decision 2026-12-28): a room typed on the row is a problem on it.
        if (d.room) ask({ kind: 'noRoom', text: Core.NO_ROOM_ASSIGNED });
      }
      out.now = { school: d.school, role: d.role, number: d.number, person: d.person, name: d.person ? nameOf(d.person) : '', adding: adding };

      // The user: matched by email and/or ID; a mismatch, a former user or a suspended account is asked about.
      var p = null;
      if (action !== 'unassign') {
        var m = ImportAssign.match_(f, ch, env);
        m.asks.forEach(ask);
        p = m.person;
        if (p) {
          out.person = Object.assign(ImportRoster.card_(p), { name: nameOf(p.email) });
          if (p.suspended && !ok.suspended) ask({ kind: 'confirm', key: 'suspended', button: 'Assign anyway', text: nameOf(p.email) + '\u2019s Google account is suspended.' });
        }
      }
      if (out.asks.length) return finish();

      // The device against the user: conflicts, then the change.
      var cur = d.person || '';
      if (action === 'unassign') {
        if (!cur) {
          if (gone) { put(serial, d, gone); return finish('undelete', 'Comes back as a Spare; nothing to unassign.'); }
          return finish('same', 'Already has no user.');
        }
        var named = f.email ? f.email === cur : f.id ? !!(ctx.people[cur] && ctx.people[cur].secondId === f.id) : true;
        if (!named && !ok.wrong) {
          ask({ kind: 'confirm', key: 'wrong', button: 'Unassign anyway', text: 'The file names another user, but ' + serial + ' is assigned to ' + nameOf(cur) + '.' });
          return finish();
        }
        out.was = { email: cur, name: nameOf(cur) };
        put(serial, asSpare(d), gone);
        return finish('change', 'Unassign: ' + serial + ' becomes a spare.');
      }
      if (cur === p.email) return finish('same', 'Already assigned to ' + nameOf(p.email) + '.');
      var mine = Object.keys(work).filter(function (s) { return work[s].person === p.email && s !== d.serial; });
      // Rules 32, 55, 69: Actions.personalAsk says which roles ask (every one but assigned and spare), the same as Assign does.
      if (!adding && Actions.personalAsk(d) && !ok.personal) {
        ask({ kind: 'confirm', key: 'personal', button: 'Make it a personal device', text: serial + ' is ' + roleWord(d) + '. Giving it to a user makes it a personal device' + (d.number ? ' and frees ' + d.number : '') + '.' });
      }
      // Rule 69: a student at another school asks "move the device?" like Assign does (ok.move takes it there, ok.school keeps it).
      var toSchool = Actions.schoolMoveTo(d, ctx.people[p.email]);
      if (toSchool && !ok.move && !ok.school) {
        ask({ kind: 'schoolDiffers', from: d.school, to: toSchool, text: nameOf(p.email) + ' is at ' + toSchool + ', but ' + serial + ' is at ' + d.school + '. Move it to ' + toSchool + '?' });
      }
      if (action === 'assign' && (cur || mine.length)) {
        ask({ kind: 'conflict', text: (cur ? serial + ' is assigned to ' + nameOf(cur) + '.' : '') + (cur && mine.length ? ' ' : '') +
          (mine.length ? nameOf(p.email) + ' already has ' + mine.join(', ') + '.' : ''), has: mine, heldBy: cur ? nameOf(cur) : '' });
      }
      if (out.asks.length) return finish();
      if (cur) out.was = { email: cur, name: nameOf(cur) };
      var roomGoes = Core.cleanRoom(d.room); // an assigned device has no room: it is cleared in the same transaction (the preview says so)
      put(serial, Object.assign(Actions.copy(d), { person: p.email, role: 'assigned', number: '', room: '', school: ok.move && toSchool ? toSchool : d.school }), gone);
      if (action === 'replace') mine.forEach(function (s) { put(s, asSpare(work[s]), null); out.others.push(s); spared[s] = true; });
      var verb = action === 'replace' ? 'Replace: ' + (mine.length ? mine.join(', ') + (mine.length === 1 ? ' becomes a spare' : ' become spares') : 'they had no other device')
        : action === 'add' ? 'Add: ' + (mine.length ? 'they keep ' + mine.join(', ') : 'they had no other device') : 'Assign';
      return finish(gone ? 'undelete' : adding ? 'new' : 'change', verb + '.' + (roomGoes ? ' Its room \u201c' + roomGoes + '\u201d is cleared: ' + Core.NO_ROOM_ASSIGNED.charAt(0).toLowerCase() + Core.NO_ROOM_ASSIGNED.slice(1) : ''));
    });

    var changes = [];
    order.forEach(function (s) {
      var t = touched[s];
      if (!t.before) changes.push({ before: null, after: t.after, deleted: t.deleted || undefined });
      else if (Plan.diff(t.before, t.after).length) changes.push({ before: t.before, after: t.after });
    });
    return Import.finish_('assignments', rows, got.unknown, changes, { others: Object.keys(spared).length });
  }
};
