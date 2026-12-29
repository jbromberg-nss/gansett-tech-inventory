// Flags: a short name an admin keeps in a list (OOD to start) that a technician puts on a student (T85, ADR-0005 rule 94).
// A flag shows a chip, a Search and Audit filter and a one-line note on the person's page, and changes no Audit check: a
// finding that is noise for one student is hidden for that person with the existing button. The list is the District setting
// "Student flags" (Management → District); the flags themselves live in the `Person_Flags` tab (person key, flag, note, who and
// when), one row per person and flag, so every archive copies them. A manual user (ManualUsers.js) may carry flags too: the
// person key is whatever People holds, an email or `manual-0001`.
//
// Every change is a transaction in the Log, one entry per field, and has an Undo (rule 17): the Undo is planned from the Log
// rows of the transaction and the flag's row as it is now, skips what was changed since, and refuses nothing the technician
// could not mend (a person who is no longer in People cannot be given a flag back). The nightly copy never touches the tab
// except once, on the first People copy: IIQ's OOD school value seeds the flag (seedFromIiq).

var Flags = {
  NOTE_MAX: 200,

  // The names an admin allows, in the order typed (Management → District → Student flags).
  list: function () {
    return String(District.get().values.flags || '').split(',').map(function (s) { return s.trim(); }).filter(String);
  },

  // The name as the list spells it (case-blind), or '' when the list has no such flag.
  canon: function (name) {
    var low = String(name == null ? '' : name).trim().toLowerCase();
    return Flags.list().filter(function (n) { return n.toLowerCase() === low; })[0] || '';
  },

  // A note as stored: one line, no control characters, no runs of spaces. Longer than NOTE_MAX is the caller's refusal.
  cleanNote: function (s) {
    return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  },

  // Person_Flags rows. A copy set up before the tab existed has no flags yet (setupSheet adds the tab); a read never fails for it.
  rows: function () {
    try { return Store.read('Person_Flags'); } catch (e) { return []; }
  },

  // Rows grouped by person: { key: [row, ...] }, each person's flags in the order they were set.
  byPerson: function (rows) {
    var o = {};
    (rows || Flags.rows()).forEach(function (r) { (o[r.person] = o[r.person] || []).push(r); });
    return o;
  },

  // Flag names by person, for the lists the page filters: { key: ['OOD'] }. Only people who carry a flag appear.
  namesByPerson: function () {
    var by = Flags.byPerson(), o = {};
    Object.keys(by).forEach(function (k) { o[k] = by[k].map(function (r) { return r.flag; }); });
    return o;
  },

  // What the person page shows: the flags this person carries (with who set each and when, and whether the admin's list still
  // has the name), and the ones still free to add. `names` maps a technician's email to a name for "set by".
  forPerson: function (person, nameFor) {
    var mine = Flags.rows().filter(function (r) { return r.person === person; });
    var list = Flags.list(), have = {};
    mine.forEach(function (r) { have[r.flag.toLowerCase()] = true; });
    return {
      items: mine.map(function (r) {
        return { flag: r.flag, note: r.note, setBy: r.setBy, setByName: (nameFor && nameFor(r.setBy)) || r.setBy, setAt: r.setAt, inList: !!Flags.canon(r.flag) };
      }),
      available: list.filter(function (n) { return !have[n.toLowerCase()]; }),
      noteMax: Flags.NOTE_MAX
    };
  },

  /**
   * Puts a flag on a student, or changes the note of a flag they carry (any technician). One transaction: "Set flag" for a new
   * flag (a Log entry for the flag and one for its note when there is one), "Flag note" for a changed note.
   * @param {{email: string}} tech
   * @param {string} person the People key (an email, or `manual-0001`)
   * @param {string} flag a name from the District list; a flag the person already carries may keep a name the admin has taken out
   * @param {string=} note one line, up to NOTE_MAX characters
   * @return {{ok: boolean, txId: ?string, message: string}}
   */
  set: function (tech, person, flag, note) {
    person = Actions.email(person);
    note = Flags.cleanNote(note);
    if (note.length > Flags.NOTE_MAX) throw Debug.userError('The note is up to ' + Flags.NOTE_MAX + ' characters.');
    return Store.withLock(function () {
      var who = Store.read('People').filter(function (p) { return p.email === person; })[0];
      if (!who) throw Debug.userError('No such user in the user list.');
      if (who.role !== 'student') throw Debug.userError('Flags are for students.');
      var low = String(flag == null ? '' : flag).trim().toLowerCase();
      var cur = Flags.rows().filter(function (r) { return r.person === person && r.flag.toLowerCase() === low; })[0] || null;
      var name = cur ? cur.flag : Flags.canon(flag);
      if (!name) throw Debug.userError('That flag is not in the list. An admin adds flags under Management \u2192 District.');
      if (cur && cur.note === note) return { ok: true, txId: null, message: 'Nothing changed.' };
      var tx = Store.tx(tech.email, cur ? 'Flag note' : 'Set flag');
      var rec = { person: person, flag: name, note: note, setBy: tech.email, setAt: tx.when };
      if (cur) tx.update('Person_Flags', cur._row, rec); else tx.append('Person_Flags', rec);
      if (!cur) tx.log({ person: person, system: 'Record', field: 'flag', old: '', 'new': name });
      if (cur || note) tx.log({ person: person, system: 'Record', field: 'flag note (' + name + ')', old: cur ? cur.note : '', 'new': note });
      Store.commit(tx);
      return { ok: true, txId: tx.id, message: cur ? 'Note saved.' : name + ' flag set.' };
    });
  },

  /**
   * Takes a flag off a person (any technician). One transaction, "Clear flag", with an Undo.
   * @param {{email: string}} tech @param {string} person the People key @param {string} flag
   * @return {{ok: boolean, txId: ?string, message: string}}
   */
  clear: function (tech, person, flag) {
    person = Actions.email(person);
    return Store.withLock(function () {
      var low = String(flag == null ? '' : flag).trim().toLowerCase();
      var cur = Flags.rows().filter(function (r) { return r.person === person && r.flag.toLowerCase() === low; })[0];
      if (!cur) return { ok: true, txId: null, message: 'Nothing changed.' };
      var tx = Store.tx(tech.email, 'Clear flag');
      tx.del('Person_Flags', cur._row);
      tx.log({ person: person, system: 'Record', field: 'flag', old: cur.flag, 'new': '' });
      if (cur.note) tx.log({ person: person, system: 'Record', field: 'flag note (' + cur.flag + ')', old: cur.note, 'new': '' });
      Store.commit(tx);
      return { ok: true, txId: tx.id, message: cur.flag + ' flag cleared.' };
    });
  },

  // --- Undo (rule 17) -----------------------------------------------------------------------------------------------

  /** @param {string} action a Log action @return {boolean} whether it is a flag change or the Undo of one */
  isFlagAction: function (action) { return /^(Undo )?(Set flag|Flag note|Clear flag)$/.test(String(action || '')); },

  /**
   * What an Undo of a flag transaction would do now, from the transaction's Log rows and the flags as they stand. Pure but for
   * reading People and Person_Flags.
   *   back     what goes back: { kind: 'remove'|'restore'|'note', flag, note, text }
   *   skipped  what stays because it was changed since (rule 17): { flag, text }
   *   refused  what would break a rule: { why, text } (the whole Undo is refused, rule 82)
   * @param {Object[]} txRows the transaction's Log rows
   * @return {{person: string, back: Object[], skipped: Object[], refused: Object[]}}
   */
  undoPlan_: function (txRows) {
    var person = '', items = {}, order = [], when = txRows[0] ? txRows[0].when : '';
    txRows.forEach(function (r) {
      if (r.system !== 'Record') return;
      person = person || r.person;
      var name = '', m = /^flag note \((.+)\)$/.exec(r.field);
      if (r.field === 'flag') name = r['new'] || r.old;
      else if (m) name = m[1];
      else return;
      var it = items[name];
      if (!it) { it = items[name] = { flag: name, kind: 'note', noteOld: '', noteNew: '' }; order.push(name); }
      if (r.field === 'flag') it.kind = r['new'] ? 'add' : 'clear';
      else { it.noteOld = r.old; it.noteNew = r['new']; }
    });
    var plan = { person: person, back: [], skipped: [], refused: [] };
    var here = Store.read('People').filter(function (p) { return p.email === person; })[0];
    var cur = {};
    Flags.rows().forEach(function (r) { if (r.person === person) cur[r.flag] = r; });
    order.forEach(function (name) {
      var it = items[name], row = cur[name] || null;
      if (it.kind === 'add') {
        if (!row) plan.skipped.push({ flag: name, text: name + ' stays off: it was cleared since.' });
        else if (row.setAt !== when) plan.skipped.push({ flag: name, text: name + ' stays on: its note was changed since.' });
        else plan.back.push({ kind: 'remove', flag: name, note: row.note, text: name + ' flag: taken off again' });
      } else if (it.kind === 'clear') {
        if (!here) plan.refused.push({ why: 'person', text: 'The person is no longer in the user list, so ' + name + ' cannot be put back on them.' });
        else if (row) plan.skipped.push({ flag: name, text: name + ' stays as it is: it was set again since.' });
        else plan.back.push({ kind: 'restore', flag: name, note: it.noteOld, text: name + ' flag: back on' + (it.noteOld ? ', with its note' : '') });
      } else {
        if (!row) plan.skipped.push({ flag: name, text: name + ' note stays as it is: the flag was cleared since.' });
        else if (row.setAt !== when) plan.skipped.push({ flag: name, text: name + ' note stays as it is: changed since.' });
        else plan.back.push({ kind: 'note', flag: name, note: it.noteOld, text: name + ' note: ' + (it.noteOld ? 'the old note comes back' : 'cleared') });
      }
    });
    return plan;
  },

  /**
   * Actions.undoPreview's answer for a flag transaction (null for any other). No device changes: `records` lists what goes back.
   * @param {Object[]} txRows @return {?Object}
   */
  undoPreview: function (txRows) {
    var first = txRows[0];
    if (!first || !Flags.isFlagAction(first.action)) return null;
    var plan = Flags.undoPlan_(txRows);
    return {
      txId: first.txId, action: first.action, when: first.when, tech: first.tech,
      devices: [], knockOns: [], names: {}, refused: plan.refused, blocked: '', gadminOnly: false, writesOn: Actions.writesOn(),
      records: plan.back.map(function (b) { return { text: b.text }; }), skippedRecords: plan.skipped.map(function (s) { return { text: s.text }; })
    };
  },

  /**
   * The Undo of a flag transaction (null for any other transaction). A transaction of its own, "Undo <action>".
   * @param {{email: string}} tech @param {Object[]} txRows the transaction's Log rows
   * @return {?{ok: boolean, txId: ?string, message: string}}
   */
  undo: function (tech, txRows) {
    var first = txRows[0];
    if (!first || !Flags.isFlagAction(first.action)) return null;
    return Store.withLock(function () {
      var plan = Flags.undoPlan_(txRows);
      if (plan.refused.length) return { ok: false, refused: plan.refused, message: 'Nothing was undone, because putting this back would break a rule. ' + plan.refused.map(function (r) { return r.text; }).join(' ') };
      if (!plan.back.length) return { ok: false, message: 'Nothing to undo: every field has changed since.' + (plan.skipped.length ? ' ' + plan.skipped.map(function (s) { return s.text; }).join(' ') : '') };
      var tx = Store.tx(tech.email, 'Undo ' + String(first.action).replace(/^Undo /, ''));
      var cur = {};
      Flags.rows().forEach(function (r) { if (r.person === plan.person) cur[r.flag] = r; });
      plan.back.forEach(function (b) {
        var row = cur[b.flag];
        if (b.kind === 'remove') {
          tx.del('Person_Flags', row._row);
          tx.log({ person: plan.person, system: 'Record', field: 'flag', old: b.flag, 'new': '' });
          if (row.note) tx.log({ person: plan.person, system: 'Record', field: 'flag note (' + b.flag + ')', old: row.note, 'new': '' });
        } else if (b.kind === 'restore') {
          tx.append('Person_Flags', { person: plan.person, flag: b.flag, note: b.note, setBy: tech.email, setAt: tx.when });
          tx.log({ person: plan.person, system: 'Record', field: 'flag', old: '', 'new': b.flag });
          if (b.note) tx.log({ person: plan.person, system: 'Record', field: 'flag note (' + b.flag + ')', old: '', 'new': b.note });
        } else {
          tx.update('Person_Flags', row._row, { person: plan.person, flag: b.flag, note: b.note, setBy: tech.email, setAt: tx.when });
          tx.log({ person: plan.person, system: 'Record', field: 'flag note (' + b.flag + ')', old: row.note, 'new': b.note });
        }
      });
      Store.commit(tx);
      var left = plan.skipped.length ? ' ' + plan.skipped.map(function (s) { return s.text; }).join(' ') : '';
      return { ok: true, txId: tx.id, devices: [], message: 'Undone.' + left };
    });
  },

  // --- day one: IIQ's out-of-district value seeds the flag, once ----------------------------------------------------

  /**
   * The first People copy to finish (and no later one) puts the OOD flag on every student whose IIQ school is the out-of-district
   * school, if IIQ carries one; a technician who clears a flag by hand keeps it cleared. It says what it did, or why it did
   * nothing, in the People copy's status (Management → Status). A copy writes no Log line (T15), so the rows say "IIQ".
   * @param {string} stamp the copy's stamp
   * @return {string} the sentence for the status, or '' when it has already run
   */
  seedFromIiq: function (stamp) {
    if (Settings.get('FLAGS_SEEDED')) return '';
    var name = Flags.canon('OOD'), say;
    var from = Store.read('People').filter(function (p) { return p.role === 'student' && p.school === 'OOD' && p.schoolSource === 'IIQ' && !Core.isManual(p); });
    if (!name) say = 'The flag list has no OOD, so no student was flagged from IIQ. Add OOD under Management \u2192 District to flag students by hand.';
    else if (!from.length) say = 'IIQ names no student at an out-of-district school, so nobody was flagged OOD on day one. Flag them by hand on their pages.';
    else {
      var have = {};
      Flags.rows().forEach(function (r) { have[r.person + '|' + r.flag] = true; });
      var adds = from.filter(function (p) { return !have[p.email + '|' + name]; }).map(function (p) {
        return { tab: 'Person_Flags', record: { person: p.email, flag: name, note: '', setBy: 'IIQ, first user copy', setAt: stamp } };
      });
      if (adds.length) Store.withLock(function () { Store.commit({ appends: adds }); });
      say = adds.length + ' student' + (adds.length === 1 ? '' : 's') + ' flagged ' + name + ' from IIQ\u2019s out-of-district school. It happens once: a flag a technician clears stays cleared.';
    }
    Settings.set('FLAGS_SEEDED', localDay_(stamp));
    return say;
  }
};
