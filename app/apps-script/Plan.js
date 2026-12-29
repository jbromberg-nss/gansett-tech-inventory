// Plan: pure planning for the tech's actions, undo and exports. Like Core, no
// Apps Script services, no I/O, no clock: callers pass "now", hash functions and
// the rows they read. app/test/plan.test.js loads Core and Plan into an empty
// context to prove it.
//
// Words (CONTEXT.md): a transaction is one action a tech took; the Log holds one
// row per field change; the master record holds device state and GAdmin gets
// copies of it (ADR-0004).

var Plan = (function () {
  // Device roles (T08, T09 round 12). Order is the order menus show them in.
  var ROLES = ['assigned', 'spare', 'library loaner', 'repair loaner', 'sub loaner', 'staff loaner',
    'lab station', 'kiosk', 'server', 'equipment'];

  // Numbered roles and the prefix their loaner/station number starts with
  // (T09 rounds 8 and 15). Other schools' numbering is still open, so a number
  // is only checked for shape, never forced into this prefix.
  var NUMBER_PREFIX = { 'library loaner': 'L', 'repair loaner': 'R', 'lab station': 'S', 'kiosk': 'K-' };

  // The master record's fields a transaction can change, in the order the Log
  // and the export list them. (name, T63: last, as in the Devices tab.)
  var RECORD_FIELDS = ['person', 'role', 'number', 'school', 'room', 'model', 'notes', 'warrantyEnd', 'mac', 'name', 'deliberateSpare'];

  // GAdmin fields the tool writes (T08), with the Directory API names.
  var GADMIN_FIELDS = ['orgUnitPath', 'annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes'];

  // The one mapping from what a transaction changed to the GAdmin fields it feeds (owner's decision D9, 2026-12-28: "only what
  // changed", ADR-0004). A change writes to Google Admin only the fields its changed record fields feed; a value somebody typed by hand
  // in another field stays until its Audit finding is settled. A GAdmin field built from several record fields is written when any of
  // them changed: the annotated user is the person (and the role, for a spare that carries the District's spare text), the annotated
  // location is the person, or else the device's school and role, the OU is the role, the school and the person, the Asset ID is the number.
  // Room, model, warranty end, MAC, name and "deliberately a spare" feed no GAdmin field of their own. `grade` is a person's field, not
  // the record's: the Advance grades step writes it into the annotated user and location (grade only). GAdmin notes are both the device
  // notes and the device's history: see googleFieldsFor.
  var GOOGLE_FEEDS = {
    person: ['orgUnitPath', 'annotatedUser', 'annotatedLocation'],
    role: ['orgUnitPath', 'annotatedUser', 'annotatedLocation'],
    school: ['orgUnitPath', 'annotatedLocation'],
    number: ['annotatedAssetId'],
    notes: ['notes'],
    grade: ['annotatedUser', 'annotatedLocation']
  };

  var HISTORY_HEAD = '--- history ---';
  var NOTES_LIMIT = 500;

  function isRole(role) { return ROLES.indexOf(role) >= 0; }
  // Library, repair, sub and staff loaners (ADR-0005 rule 55): not lent in the tool, so giving one to a person makes it theirs.
  function isLoaner(role) { return /loaner$/.test(String(role || '')) && ROLES.indexOf(role) >= 0; }
  function numbered(role) { return Object.prototype.hasOwnProperty.call(NUMBER_PREFIX, role); }

  /**
   * The one definition of "the same number" (ADR-0005 rules 39, 65, 67): every check of who holds a number compares
   * these keys, never the raw text, and only among devices of the same role. "L3", "L03" and a bare "3" typed for a
   * library loaner are one number; "S3" is another (its letter differs). Only a number that is a numbered role's
   * letter plus digits folds its leading zeros; a kiosk's place code ("K-CAF01") and anything else is compared as
   * text. The role is used only for bare digits (their prefix).
   * @param {string} role the device's role, or '' when it is not known
   * @param {string} number as typed or stored
   * @return {string} '' for no number, else the number in its one written form ("L3")
   */
  function numberKey(role, number) {
    var n = String(number == null ? '' : number).trim().toUpperCase().replace(/\s+/g, '');
    if (!n) return '';
    if (/^\d+$/.test(n)) n = (NUMBER_PREFIX[role] || '') + n;
    var m = /^(L|R|S|K-)0*(\d+)$/.exec(n);
    return m ? m[1] + m[2] : n;
  }

  // What a tech typed in the Number box, as it is stored: upper case, no spaces, no leading zeros ("L03" -> "L3");
  // bare digits take the role's prefix ("7" -> "L7"), a kiosk's place code takes "K-" ("caf1" -> "K-CAF1").
  // Returns '' for an empty box.
  function normaliseNumber(role, typed) {
    var n = String(typed == null ? '' : typed).trim().toUpperCase().replace(/\s+/g, '');
    if (!n) return '';
    if (role === 'kiosk' && !/^\d+$/.test(n) && n.indexOf('K-') !== 0) n = 'K-' + n;
    return numberKey(role, n);
  }

  function validNumber(number) {
    return /^[A-Z0-9][A-Z0-9-]{0,11}$/.test(number);
  }

  /**
   * Whether a text has the shape of a number of this role: the role's letter and one to four digits ("L7", "S12", "R3"), or for a
   * kiosk "K-" and a place code ("K-HALL"). Add reads a loaner or station number out of a Google Asset ID only when it fits, so an
   * Asset ID such as "SURFACE3" or "LIB-CART" is never taken for lab station SURFACE3.
   * @param {string} role a numbered role
   * @param {string} number the text, upper case
   * @return {boolean}
   */
  function numberFits(role, number) {
    var prefix = NUMBER_PREFIX[role], n = String(number == null ? '' : number);
    if (!prefix || !validNumber(n)) return false;
    return role === 'kiosk' ? /^K-[A-Z0-9][A-Z0-9-]{0,9}$/.test(n) : new RegExp('^' + prefix + '\\d{1,4}$').test(n);
  }

  /** @param {string} number a typed or Google Asset ID text, upper case @return {string} the one numbered role it is shaped like, or '' */
  function roleOfNumber(number) {
    var roles = Object.keys(NUMBER_PREFIX).filter(function (r) { return numberFits(r, number); });
    return roles.length === 1 ? roles[0] : '';
  }

  /**
   * The other device at a school that holds this number: same role, same numberKey (the one test every path uses
   * before it writes a number). A device of another role never holds it.
   * @param {string} role the role of the device that would carry the number
   * @param {string} number
   * @param {string} school
   * @param {Array<{serial: string, school: string, role: string, number: string}>} devices every device in inventory
   * @param {string=} exceptSerial the device itself, which does not hold it against itself
   * @return {?Object} the holder's record, or null
   */
  function holderOf(role, number, school, devices, exceptSerial) {
    var key = numberKey(role, number);
    if (!key) return null;
    for (var i = 0; i < devices.length; i++) {
      var o = devices[i];
      if (o.serial !== exceptSerial && o.school === school && o.role === role && o.number && numberKey(role, o.number) === key) return o;
    }
    return null;
  }

  // The numbers a school's devices of one numbered role hold, as whole numbers: "L3" and "L03" both hold 3 (T72).
  function heldNumbers(role, school, devices) {
    var re = new RegExp('^' + NUMBER_PREFIX[role] + '(\\d+)$'), held = {};
    devices.forEach(function (d) {
      var m = d.school === school && d.role === role && d.number && re.exec(numberKey(role, d.number));
      if (m) held[Number(m[1])] = true;
    });
    return held;
  }

  // The lowest free number for a role at a school: L1, L2... (kiosks have place codes, so they get no
  // suggestion). With a number range set for the school and role (rule 65) it is the lowest free number
  // in the range; a full range goes on above it, so a device is never left without a number.
  function nextFreeNumber(role, school, devices) {
    var prefix = NUMBER_PREFIX[role];
    if (!prefix || role === 'kiosk') return '';
    var held = heldNumbers(role, school, devices);
    var range = Core.numberRange(school, role);
    for (var n = range ? range.from : 1; n < 10000; n++) if (!held[n]) return prefix + n;
    return '';
  }

  /**
   * The number a device carries to another school (ADR-0005 rules 39 and 67). It keeps its own number unless another
   * device of its role at that school holds it (numberKey: L03 is L3); then it takes the next free number for its
   * role there (Plan.nextFreeNumber: the school's range). A kiosk's number is a place code, so it has no next number:
   * the number is blank.
   * @param {{serial: string, role: string, school: string, number: string}} device
   * @param {string} school the school it moves to
   * @param {Array<{serial: string, school: string, number: string}>} devices every device in inventory
   * @return {{number: string, changed: boolean}} the number it will have, and whether that differs from its own
   */
  function numberAtSchool(device, school, devices) {
    var own = device.number || '';
    if (!own || school === device.school) return { number: own, changed: false };
    if (!holderOf(device.role, own, school, devices, device.serial)) return { number: own, changed: false };
    return { number: nextFreeNumber(device.role, school, devices.filter(function (o) { return o.serial !== device.serial; })), changed: true };
  }

  /**
   * The warnings for numbers that landed outside their school's configured range (rule 65: a full range goes on above
   * it, so a device always has a number). Never a refusal: the technician is told, every time, how far the range has
   * gone: "NPS lab stations run S1 to S24; S25 is 1 beyond the end (the range is unchanged)."
   * Several numbers of one school and role are one line. A number inside its range, a role with no range at the
   * school, and a kiosk's place code say nothing.
   * @param {Array<{role: string, school: string, number: string}>} items the numbers just given
   * @return {string[]} one sentence per school, role and side of the range
   */
  function rangeNotes(items) {
    var groups = {}, order = [];
    items.forEach(function (it) {
      var prefix = NUMBER_PREFIX[it.role], range = prefix && it.role !== 'kiosk' ? Core.numberRange(it.school, it.role) : null;
      var m = range && new RegExp('^' + prefix + '(\\d+)$').exec(numberKey(it.role, it.number));
      if (!m) return;
      var n = Number(m[1]), side = n > range.to ? 'end' : n < range.from ? 'start' : '';
      if (!side) return;
      var k = it.school + '|' + it.role + '|' + side;
      if (!groups[k]) { groups[k] = { school: it.school, role: it.role, prefix: prefix, range: range, side: side, nums: [] }; order.push(k); }
      if (groups[k].nums.indexOf(n) < 0) groups[k].nums.push(n);
    });
    return order.map(function (k) {
      var g = groups[k], P = g.prefix, nums = g.nums.sort(function (a, b) { return a - b; });
      var names = nums.slice(0, 6).map(function (n) { return P + n; }).join(', ') + (nums.length > 6 ? ' and ' + (nums.length - 6) + ' more' : '');
      var far = g.side === 'end' ? nums[nums.length - 1] - g.range.to : g.range.from - nums[0];
      // The range setting itself does not change (rule 84: the numbers run on, warned every time), so the note says how far outside it is.
      return g.school + ' ' + g.role + 's run ' + rangeText(g.role, g.range) + '; ' + (nums.length === 1 ? names + ' is ' : 'these ' + nums.length + ' are ' + names + ', up to ') +
        far + (g.side === 'end' ? ' beyond the end' : ' before the start') + ' (the range is unchanged).';
    });
  }

  /** @return {string} the warning for one number outside its range (see rangeNotes), or '' */
  function rangeNote(role, school, number) {
    return rangeNotes([{ role: role, school: school, number: number }])[0] || '';
  }

  // The numbers in a range that no device of the school and role holds, as "S9", "S14" (rule 65).
  function missingNumbers(role, school, devices, range) {
    var held = heldNumbers(role, school, devices), out = [];
    for (var n = range.from; n <= range.to; n++) if (!held[n]) out.push(NUMBER_PREFIX[role] + n);
    return out;
  }

  /** @return {string} the letter a role's numbers start with ("S" for a lab station) */
  function prefixOf(role) { return NUMBER_PREFIX[role] || ''; }

  // A range in words: "S1 to S24".
  function rangeText(role, range) { return NUMBER_PREFIX[role] + range.from + ' to ' + NUMBER_PREFIX[role] + range.to; }

  // Field-level differences between two versions of a device record.
  function diff(before, after) {
    var out = [];
    RECORD_FIELDS.forEach(function (f) {
      var a = before ? String(before[f] == null ? '' : before[f]) : '';
      var b = after ? String(after[f] == null ? '' : after[f]) : '';
      if (a !== b) out.push({ field: f, old: a, 'new': b });
    });
    return out;
  }

  /**
   * What a device record lacks to be saved (ADR-0005 rule 6): a school that is in Management → Schools, and a role the tool
   * knows. Asked of every row written to the Devices tab and to the Deleted_Devices tab (Store.deviceFaults), so a device is
   * never kept, in inventory or deleted, without them.
   * @param {Object} rec a Devices or Deleted_Devices record
   * @param {string[]} schools the codes of the schools that exist
   * @return {Array<{field: string, text: string}>} what is missing, as it reads after "has" ("no school"); empty when the record is whole
   */
  function deviceFaults(rec, schools) {
    var out = [], school = String(rec && rec.school || '').trim(), role = String(rec && rec.role || '').trim();
    if (!school) out.push({ field: 'school', text: 'no school' });
    else if ((schools || []).indexOf(school) < 0) out.push({ field: 'school', text: 'the school ' + school + ', which is not in Management \u2192 Schools' });
    if (!role) out.push({ field: 'role', text: 'no role' });
    else if (!isRole(role)) out.push({ field: 'role', text: 'the role ' + role + ', which is not a role the tool knows' });
    return out;
  }

  /**
   * The refusal for records that lack a school or a role, in plain words naming each device and what it lacks (the first
   * three; the rest are counted). One device reads "Pick its school first: FX1 has no school, ..."; several read "Pick their schools first: ...".
   * @param {Array<{serial: string, tab: string, faults: Array<{field: string, text: string}>}>} found Store.deviceFaults' answer
   * @param {boolean=} noHint leave out the closing sentence that says where to set what is missing (the Fill in dialog is already open)
   * @return {string}
   */
  function faultText(found, noHint) {
    var by = {}, serials = [];
    found.forEach(function (f) { if (!by[f.serial]) { by[f.serial] = f; serials.push(f.serial); } });
    var fields = [];
    found.forEach(function (f) { f.faults.forEach(function (x) { if (fields.indexOf(x.field) < 0) fields.push(x.field); }); });
    var many = serials.length > 1;
    var need = fields.join(' and ');
    var shown = serials.slice(0, 3).map(function (s) {
      return (s || 'A device') + ' has ' + by[s].faults.map(function (x) { return x.text; }).join(' and ');
    }).join('; ') + (serials.length > 3 ? '; and ' + (serials.length - 3) + ' more' : '');
    return 'Pick ' + (many ? 'their' : 'its') + ' ' + need + (many && fields.length === 1 ? 's' : '') + ' first: ' + shown + ', and a device is never saved without ' +
      (fields.length === 1 ? 'a ' + fields[0] : 'a school and a role') + '. Nothing was written.' +
      (noHint ? '' : ' Fill in\u2026 on its Audit finding or its page sets what is missing.');
  }

  /**
   * The GAdmin fields one change writes (see GOOGLE_FEEDS): the union of what its changed record fields feed, plus the notes, which carry
   * the history line every change of a device adds. Pure.
   *  - A device that is new to the record, or comes back (no `before`), is the whole device by nature: every field.
   *  - A resync is the tech asking for the record to be written: every field, or `only` (an Audit fix writes the field its finding is about).
   *  - Anything else: what `fields` (the record's field changes, as Plan.diff gives them) feed; a leaving-class spare (`spareFrom`) always
   *    writes the annotated user, an Undo's `restoreOu` the OU.
   * `text` says whether the device notes text goes from the record (the record's notes changed, or the whole device is written);
   * otherwise only the history line is added and the device notes Google Admin holds stay as they are.
   * @param {{before: ?Object, after: ?Object, fields: ?Object[], resync: ?boolean, only: ?string[], spareFrom: ?string, restoreOu: ?Object}} change
   * @return {{fields: string[], text: boolean, whole: boolean}} fields in GADMIN_FIELDS order
   */
  function googleFieldsFor(change) {
    var all = { fields: GADMIN_FIELDS.slice(), text: true, whole: true };
    if (!change.before) return all;
    var set = {};
    if (change.resync) {
      var only = (change.only || []).filter(function (f) { return GADMIN_FIELDS.indexOf(f) >= 0; });
      if (!only.length) return all;
      only.forEach(function (f) { set[f] = true; });
    } else {
      var changed = change.fields || [];
      changed.forEach(function (c) { (GOOGLE_FEEDS[c.field] || []).forEach(function (f) { set[f] = true; }); });
      if (changed.length) set.notes = true; // the history line
      if (change.spareFrom) set.annotatedUser = true;
      if (change.restoreOu) set.orgUnitPath = true;
    }
    var fields = GADMIN_FIELDS.filter(function (f) { return set[f]; });
    var wrote = function (name) { return (change.fields || []).some(function (c) { return c.field === name; }); };
    return { fields: fields, text: change.resync ? !!set.notes : wrote('notes'), whole: false };
  }

  // What the tool writes to GAdmin for a record (T08, ADR-0004). orgUnitPath
  // is null when no OU rule covers the device yet (T14's OU table): the tool
  // then leaves the OU alone.
  // liveAnnotatedUser (T71): what Google Admin holds on the device now. A spare whose annotated user is the District's
  // spare text ("Spare from Class of 2027", written by the summer step) keeps it until it is assigned again.
  function gadminTarget(device, person, liveAnnotatedUser) {
    var spare = !person && device.role === 'spare' && liveAnnotatedUser && typeof District !== 'undefined' &&
      Core.isSpareText(liveAnnotatedUser, District.get().values.spareText);
    return {
      orgUnitPath: Core.ouFor(device, person, typeof Settings !== 'undefined' ? String(Settings.get('OOD_OU') || '').trim() : ''),
      annotatedUser: spare ? String(liveAnnotatedUser) : Core.annotatedUser(person),
      annotatedLocation: Core.annotatedLocation(device, person),
      annotatedAssetId: device.number || ''
    };
  }

  /**
   * What happens to a device's OU when its record changes (T57, ADR-0005 rules 37 and 38), as one line for the
   * preview and the result, or null when nothing needs saying.
   *  - A Chromebook whose role (or school) changed to a role with an OU box that is blank, or to a role with no
   *    OU setting at all: "OU not moved: no spare OU set for NPS". (A set box means it moves: no line.)
   *  - A Windows device (PDQ, no Google Admin record) whose role, school or "has a user" changed: the tool never
   *    moves it, so it says "Move this device's Active Directory OU by hand: spare at NPS". Nothing is stored.
   * @param {Object|null} before the record before; null for a device that is new or comes back
   * @param {Object|null} after the record after; null for a delete, which says nothing
   * @param {string} kind 'chromebook', 'windows' or anything else (not known to Google Admin or PDQ: nothing said)
   * @param {School[]=} schools default: this execution's schools
   * @return {{kind: string, role: string, school: string, text: string}|null} kind is 'blank', 'nosetting' or 'ad'
   */
  function ouNote(before, after, kind, schools) {
    if (!after) return null;
    var roleChanged = !before || before.role !== after.role;
    var schoolChanged = !before || before.school !== after.school;
    var note = function (k, text) { return { kind: k, role: after.role, school: after.school, text: text }; };
    if (kind === 'chromebook') {
      if (after.role === 'assigned' || (!roleChanged && !schoolChanged)) return null;
      if (Core.roleOuFor(after.school, after.role, schools)) return null;
      if (Core.ROLE_OU_ROLES.indexOf(after.role) < 0) return note('nosetting', 'OU not moved: ' + after.role + ' devices have no OU setting');
      return note('blank', 'OU not moved: no ' + after.role + ' OU set for ' + after.school);
    }
    if (kind === 'windows') {
      var userChanged = !before || !!before.person !== !!after.person;
      if (!roleChanged && !schoolChanged && !userChanged) return null;
      return note('ad', adText(after.role, after.school));
    }
    return null;
  }

  /**
   * The line for a staff Chromebook that is given out while it sits in a student OU or the school's Spare OU and the school's
   * staff OU is blank (rules 38, 51, T69): the tool leaves the OU alone and says where it is, so the technician moves it by hand.
   * A manual user's Chromebook gets the same line (rule 96): they sit in no OU the tool knows, so Core.ouFor leaves the device where it is.
   * @param {Object} after the record after the change
   * @param {Object|null} person the person it goes to (Actions.person)
   * @param {string} liveOu the OU Google Admin shows now
   * @param {School[]=} schools default: this execution's schools
   * @return {{kind: string, role: string, school: string, text: string}|null} kind 'staffou'
   */
  function staffOuNote(after, person, liveOu, schools) {
    if (!after || after.role !== 'assigned' || !person || (person.role !== 'staff' && !Core.isManual(person)) || !liveOu) return null;
    if (Core.ouFor(after, person, '', schools)) return null; // the staff OU is set: the device moves there
    var spare = Core.roleOuFor(after.school, 'spare', schools);
    var inSpare = !!spare && liveOu === spare;
    if (!inSpare && !/\/Students(\/|$)/i.test(liveOu)) return null;
    var where = inSpare ? spare.split('/').pop() : liveOu.split('/').slice(2).join('/');
    return { kind: 'staffou', role: after.role, school: after.school, text: 'OU left alone: it is in ' + where + ', move it by hand' };
  }

  /** The reminder for a Windows device, also shown on its device page (derived, never stored). */
  function adText(role, school) { return 'Move this device\'s Active Directory OU by hand: ' + role + ' at ' + school; }

  // "Max Chilton (6)", "Toto Wolff (Staff)", or the email when the person is unknown.
  function shortName(person, email) {
    if (!person) return email || '';
    var tag = Core.gradeTag(person);
    return (person.firstName + ' ' + person.lastName).trim() + (tag ? ' (' + tag + ')' : '');
  }

  // One history line for GAdmin notes (T08): "12/09 Assigned Max Chilton (6), Stella".
  function historyLine(whenIso, phrase, techSurname) {
    return whenIso.slice(5, 7) + '/' + whenIso.slice(8, 10) + ' ' + phrase + (techSurname ? ', ' + techSurname : '');
  }

  // What a transaction did to one device, in a few words, from its field changes.
  //   changes: [{field, old, new}]   people: email -> person
  // `added` is true for a device that is new to the record (Add, an import row), not one that comes back: the line says "Added",
  // and "Added and assigned to <name>" when it arrives with a person (rule 62).
  function phrase(action, changes, people, added) {
    var parts = [];
    var by = {};
    changes.forEach(function (c) { by[c.field] = c; });
    if (added) return 'Added' + (by.person && by.person['new'] ? ' and assigned to ' + shortName(people[by.person['new']], by.person['new']) : '');
    if (by.inventory) return by.inventory['new'] === 'in' ? 'Restored to inventory' : 'Deleted (' + by.inventory['new'].replace(/^deleted:?\s*/, '') + ')';
    if (by.person) {
      if (by.person['new']) parts.push('Assigned ' + shortName(people[by.person['new']], by.person['new']));
      else parts.push('Unassigned ' + shortName(people[by.person.old], by.person.old));
    }
    if (by.role && !(by.person && (by.role['new'] === 'assigned' || by.role['new'] === 'spare'))) {
      parts.push('Now ' + by.role['new']);
    }
    if (by.number) parts.push(by.number['new'] ? 'Numbered ' + by.number['new'] : 'Number ' + by.number.old + ' removed');
    if (by.school) parts.push('School ' + by.school['new']);
    if (by.room) parts.push(by.room['new'] ? 'Room ' + by.room['new'] : 'Room cleared');
    if (by.notes && !parts.length) parts.push('Notes edited');
    if (by.warrantyEnd) parts.push('Warranty end ' + (by.warrantyEnd['new'] || 'cleared'));
    if (by.model) parts.push('Model ' + by.model['new']);
    if (!parts.length) parts.push(action);
    var text = parts.join('; ');
    return /^Undo/.test(action) ? 'Undo: ' + text : text;
  }

  // The history lines already in a GAdmin notes field, newest first.
  function parseHistory(gadminNotes) {
    var s = String(gadminNotes || '');
    var at = s.indexOf(HISTORY_HEAD);
    if (at < 0) return [];
    return s.slice(at + HISTORY_HEAD.length).split('\n').map(function (l) { return l.trim(); }).filter(String);
  }

  // GAdmin notes (T08): device notes, a blank line, "--- history ---", then the
  // history newest first, cut to 500 characters by dropping the oldest lines.
  // The newest line always fits; device notes give way first.
  function notesWithHistory(deviceNotes, historyLines, limit) {
    limit = limit || NOTES_LIMIT;
    var lines = historyLines.slice();
    if (!lines.length) return String(deviceNotes || '').slice(0, limit);
    var head = '\n\n' + HISTORY_HEAD + '\n';
    var notes = String(deviceNotes || '');
    var newest = lines[0].slice(0, limit - head.length);
    var roomForNotes = limit - head.length - newest.length;
    if (notes.length > roomForNotes) notes = notes.slice(0, Math.max(0, roomForNotes));
    if (!notes) head = HISTORY_HEAD + '\n';
    var text = notes + head + newest;
    for (var i = 1; i < lines.length; i++) {
      if (text.length + 1 + lines[i].length > limit) break;
      text += '\n' + lines[i];
    }
    return text;
  }

  // The device notes part of a GAdmin notes field (what comes before the history).
  function deviceNotesPart(gadminNotes) {
    var s = String(gadminNotes || '');
    var at = s.indexOf(HISTORY_HEAD);
    return (at < 0 ? s : s.slice(0, at)).replace(/\s+$/, '');
  }

  // --- undo ------------------------------------------------------------------

  // Plans the undo of a transaction (or one device's part of it) on the
  // master record (IIQ Sync ADR-0007, T15):
  //   txRows       the transaction's Log rows
  //   laterRows    Log rows written after it (any transaction)
  //   current      serial -> current record, or { deleted: true, record } for a deleted device
  //   devices      every record in inventory (for knock-on checks)
  //   rules        optional { isPerson(email), needsRoom(record), isSchool(code) }: what the rules need to know (T68, see undoRules_)
  // Returns { devices: [{ serial, back: [{field, from, to}], skipped: [{field, now, by, when, why?, ...}],
  //           inventory: 'restore'|'delete'|'remove'|null, deleted: boolean }], knockOns: [{ serial, person, text }] }.
  // A skipped field has `why` when a rule, not a later change, kept it: 'former', 'noUser', 'number', 'room', 'deletedAgain',
  // 'school', 'required', 'removed'. A rule that keeps something from going back makes the whole Undo refuse (undoRefusals);
  // a field changed since (no `why`) is still only left alone (rule 17).
  // inventory 'remove' is the Undo of an Add: the device leaves the record only, it is not a delete (Actions.undo).
  // Two rules from ADR-0005 shape it (T49): a transaction that changed whether a device is in inventory
  // (a delete, an undelete, an add) is undone by that one change alone, never field by field (a restore
  // is a bare spare, rule 9, so the user, room and number a delete cleared do not come back); and a device
  // that is deleted now is never changed by an older transaction (rules 8, 17): its item says deleted: true
  // and has nothing in back.
  function undoPlan(txRows, laterRows, current, devices, onlySerial, rules) {
    var bySerial = {};
    var order = [];
    txRows.forEach(function (r) {
      if (r.system !== 'Record' || !r.serial) return;
      if (onlySerial && r.serial !== onlySerial) return;
      if (!bySerial[r.serial]) { bySerial[r.serial] = []; order.push(r.serial); }
      bySerial[r.serial].push(r);
    });
    var plan = { devices: [], knockOns: [] };
    var gaining = {}; // person -> serial they get back
    order.forEach(function (serial) {
      var item = { serial: serial, back: [], skipped: [], inventory: null, deleted: false };
      var cur = current[serial] || null;
      var deleted = !!(cur && cur.deleted);
      var rec = cur ? (deleted ? cur.record : cur) : null;
      var changesInventory = bySerial[serial].some(function (r) { return r.field === 'inventory'; });
      if (deleted && !changesInventory) item.deleted = true;
      bySerial[serial].forEach(function (r) {
        if (r.field === 'inventory') {
          var nowIn = !!cur && !deleted;
          var wasIn = r.old === 'in';
          if (wasIn && !nowIn && deleted) {
            // Deleted again since (a later undelete, then a delete of its own): this transaction's delete is not the one that
            // holds it now (rules 8, 54). Undo of an undelete puts the delete back as it was, with this transaction's own
            // date, so then it still is this delete and can be undone.
            var again = laterRows.filter(function (l) { return l.serial === serial && l.system === 'Record' && l.field === 'inventory'; });
            if (again.length && String(rec && rec.deleted || '') !== String(r.when || '')) item.skipped.push({ field: 'inventory', now: 'deleted', by: again[again.length - 1].tech || '', when: again[again.length - 1].when || '', why: 'deletedAgain' });
            // Rules 6 and 45: a device does not come back at a school that is gone, or at none.
            else if (rules && rules.isSchool && !rules.isSchool(rec && rec.school)) item.skipped.push({ field: 'inventory', now: 'deleted', by: '', when: '', why: 'school', want: String(rec && rec.school || '') });
            else item.inventory = 'restore';
          } else if (wasIn && !cur) {
            // An Undo of an Add took it out of the record: an Undo cannot bring it back (Add it again).
            item.skipped.push({ field: 'inventory', now: 'not in the record', by: '', when: '', why: 'removed' });
          } else if (!wasIn && nowIn) item.inventory = r.old === '' ? 'remove' : 'delete';
          else item.skipped.push({ field: 'inventory', now: nowIn ? 'in' : 'deleted', by: '', when: '' });
          return;
        }
        if (changesInventory || item.deleted) return;
        var now = rec ? String(rec[r.field] == null ? '' : rec[r.field]) : '';
        var later = laterRows.filter(function (l) { return l.serial === serial && l.system === 'Record' && l.field === r.field; });
        if (now === r['new'] && !later.length) {
          item.back.push({ field: r.field, from: r['new'], to: r.old });
        } else {
          var last = later[later.length - 1] || {};
          item.skipped.push({ field: r.field, now: now, by: last.tech || '', when: last.when || '' });
        }
      });
      if (!changesInventory && !item.deleted) groupSince_(item, rec, laterRows);
      plan.devices.push(item);
    });
    if (rules) undoRules_(plan.devices, current, devices, rules);
    plan.devices.forEach(function (it) { it.back.forEach(function (b) { if (b.field === 'person' && b.to) gaining[b.to] = it.serial; }); });
    // Knock-on: a person who gets a device back but holds another one now.
    Object.keys(gaining).forEach(function (email) {
      var serial = gaining[email];
      devices.forEach(function (d) {
        if (d.person !== email || d.serial === serial) return;
        var undone = plan.devices.some(function (it) {
          return it.serial === d.serial && it.back.some(function (b) { return b.field === 'person'; });
        });
        if (!undone) plan.knockOns.push({ serial: d.serial, person: email, text: 'Also unassign ' + d.serial + ', so they do not end up with two devices' });
      });
    });
    return plan;
  }

  // Whether a device is assigned, and to whom, what role it has and which number it holds are one fact about it (rules 17, 39, 54, 55): an
  // assigned device has a person and no number, a loaner or lab station has a number and no person. So person, role and number go back
  // together or not at all: when any one of them was changed since (by a later Log row, or because it no longer is what the transaction left),
  // none of the three the transaction changed goes back, and each is listed as changed since. Putting back only the one that did not change
  // would hand a spare a loaner's number, number an assigned device, or lend a loaner to a person.
  // The room is part of the same fact (owner decision 2026-12-28: an assigned device has no room, and a spare or kiosk made personal loses it), so it
  // goes back with them when the transaction moved any of the three: an Undo of an assign brings the room back, and an Undo of an unassign leaves
  // the device assigned with no room. A transaction that changed only the room is not grouped: it is the room alone, and a later change to the
  // room alone does not stop a role from going back (only a later person, role or number does).
  var GROUP_FIELDS = ['person', 'role', 'number', 'room'];
  var LATER_GROUP_FIELDS = ['person', 'role', 'number'];
  function groupSince_(item, rec, laterRows) {
    var inGroup = item.back.filter(function (b) { return GROUP_FIELDS.indexOf(b.field) >= 0; });
    // The room alone (an edit of the room) has nothing to keep it with: it is grouped only when the transaction also moved the person, role or number.
    var moved = item.back.concat(item.skipped).some(function (b) { return LATER_GROUP_FIELDS.indexOf(b.field) >= 0; });
    if (!inGroup.length || !moved) return;
    var since = item.skipped.filter(function (s) { return GROUP_FIELDS.indexOf(s.field) >= 0 && !s.why; })[0];
    if (!since) {
      var l = laterRows.filter(function (x) { return x.serial === item.serial && x.system === 'Record' && LATER_GROUP_FIELDS.indexOf(x.field) >= 0; }).pop();
      if (l) since = { by: l.tech, when: l.when };
    }
    if (!since) return;
    inGroup.forEach(function (b) {
      item.skipped.push({ field: b.field, now: String(rec && rec[b.field] != null ? rec[b.field] : ''), by: since.by || '', when: since.when || '' });
    });
    item.back = item.back.filter(function (b) { return GROUP_FIELDS.indexOf(b.field) < 0; });
  }

  /**
   * What an Undo may not do (ADR-0005 rule 54, rules 5, 6, 39 and 45): after the fields it would put back, no device may
   * have an assigned role with no user, a user who is not in People, a number another device holds at the same
   * school, no room when a kiosk, equipment or desktop needs one, no school or no role, or a school that is not one any
   * more. A field that would break one is moved from `back` to `skipped` with a `why` (undoRefusals then turns every such
   * `why` into a reason the whole Undo is refused). Skipping one field can leave another in the way (a skipped person
   * leaves "Assigned" with nobody), so the checks repeat until nothing more is skipped.
   * @param {Array} items the plan's devices, changed in place
   * @param {Object} current serial -> current record (or { deleted, record })
   * @param {Array} devices every record in inventory
   * @param {{isPerson: function(string): boolean, needsRoom: function(Object): string, isSchool: ?function(string): boolean}} rules
   */
  function undoRules_(items, current, devices, rules) {
    var live = items.filter(function (it) { return it.back.length && current[it.serial] && !current[it.serial].deleted; });
    function cur(it) { return current[it.serial]; }
    // The record a device would have after the undo: its current one with the fields in `back` put back.
    function after(it) {
      var rec = Object.assign({}, cur(it));
      it.back.forEach(function (b) { rec[b.field] = b.to; });
      return rec;
    }
    function skip(it, field, why, extra) {
      var at = -1;
      it.back.forEach(function (b, i) { if (b.field === field) at = i; });
      if (at < 0) return false;
      var b = it.back.splice(at, 1)[0];
      it.skipped.push(Object.assign({ field: field, now: String(cur(it)[field] == null ? '' : cur(it)[field]), by: '', when: '', why: why, want: b.to }, extra || {}));
      return true;
    }
    function backs(it, field) { return it.back.some(function (b) { return b.field === field; }); }
    // Who holds which number at which school after the undo: the plan's devices as they would be, the others as they are.
    var held, where;
    function place(serial, school, number, role) {
      var old = where[serial];
      if (old && held[old]) held[old] = held[old].filter(function (x) { return x !== serial; });
      var key = number ? school + '\u0000' + role + '\u0000' + numberKey(role, number) : '';
      where[serial] = key;
      if (key) (held[key] = held[key] || []).push(serial);
    }
    for (var pass = 0, changed = true; changed && pass < 6; pass++) {
      changed = false;
      held = {}; where = {};
      devices.forEach(function (d) { place(d.serial, d.school, d.number || '', d.role); });
      live.forEach(function (it) { var r = after(it); place(it.serial, r.school, r.number || '', r.role); });
      live.forEach(function (it) {
        var rec = after(it), now = cur(it);
        // Rule 5: only someone in People is assigned.
        if (backs(it, 'person') && rec.person && !rules.isPerson(rec.person)) { skip(it, 'person', 'former', { person: rec.person }); changed = true; rec = after(it); }
        // Rule 6: a device keeps a school and a role. Rule 45: a school that has been retired is not put back.
        if (backs(it, 'school') && !String(rec.school || '')) { skip(it, 'school', 'required'); changed = true; rec = after(it); }
        else if (backs(it, 'school') && rules.isSchool && !rules.isSchool(rec.school)) { skip(it, 'school', 'school'); changed = true; rec = after(it); }
        if (backs(it, 'role') && !String(rec.role || '')) { skip(it, 'role', 'required'); changed = true; rec = after(it); }
        // An assigned role needs a user: a person left out leaves "Assigned" behind.
        if (backs(it, 'role') && rec.role === 'assigned' && !rec.person) { skip(it, 'role', 'noUser'); changed = true; rec = after(it); }
        // And a user needs the Assigned role (rules 39, 55): a loaner, spare or lab station with a user is a loan, which the tool never makes.
        if (rec.person && rec.role !== 'assigned') {
          if (backs(it, 'person')) { skip(it, 'person', 'loan', { role: rec.role }); changed = true; rec = after(it); }
          else if (backs(it, 'role')) { skip(it, 'role', 'loan', { person: rec.person }); changed = true; rec = after(it); }
        }
        // A number belongs to a numbered role (rule 39): an assigned device, a spare or a sub loaner holds none.
        if (rec.number && !numbered(rec.role)) {
          if (backs(it, 'number')) { skip(it, 'number', 'unnumbered', { role: rec.role }); changed = true; rec = after(it); }
          else if (backs(it, 'role')) { skip(it, 'role', 'unnumbered', { number: rec.number }); changed = true; rec = after(it); }
        }
        // Rule 39: one device holds a number at a school.
        var holderOf = function (r) {
          var list = r.number ? held[r.school + '\u0000' + r.role + '\u0000' + numberKey(r.role, r.number)] || [] : [];
          return list.filter(function (x) { return x !== it.serial; })[0] || '';
        };
        var holder = holderOf(rec);
        if (holder && backs(it, 'number')) { skip(it, 'number', 'number', { holder: holder }); changed = true; rec = after(it); holder = holderOf(rec); }
        if (holder && backs(it, 'school')) { skip(it, 'school', 'number', { holder: holder, number: rec.number }); changed = true; rec = after(it); }
        place(it.serial, rec.school, rec.number || '', rec.role);
        // Rule 6: a kiosk, equipment or desktop keeps a room. Only what the undo itself would cause counts.
        var why = rules.needsRoom(rec);
        if (why && !rec.room) {
          if (backs(it, 'room')) { skip(it, 'room', 'room', { kind: why }); changed = true; }
          else if (backs(it, 'role') && !(rules.needsRoom(now) && !now.room)) { skip(it, 'role', 'room', { kind: why }); changed = true; }
        }
      });
    }
  }

  /**
   * Why an Undo is refused as a whole (owner decision 2026-12-22, ADR-0005 rules 17 and 54): every place where putting
   * something back would break a rule, in plain words with what to fix first. Nothing in `plan` is changed. A field that was
   * only changed since (no `why`) is not a reason: Undo leaves it alone, as rule 17 says.
   * @param {{devices: Array}} plan the result of undoPlan
   * @param {Object<string, string>=} names email -> name (People, then Former users), for a person who left the user list
   * @return {Array<{serial: string, field: string, why: string, text: string}>} empty when the Undo may go ahead
   */
  function undoRefusals(plan, names) {
    names = names || {};
    var out = [];
    var add = function (serial, field, why, text) { out.push({ serial: serial, field: field, why: why, text: text }); };
    plan.devices.forEach(function (it) {
      var sn = it.serial;
      if (it.deleted) add(sn, '', 'deleted', sn + ' is deleted now, and nothing may change a deleted device. Fix first: Undelete it on its page.');
      it.skipped.forEach(function (s) {
        if (!s.why) return;
        var holder = s.holder || 'another device', want = s.want || '';
        var text;
        switch (s.why) {
          case 'former':
            text = sn + ' would go back to ' + (names[s.person] ? names[s.person] + ', who is' : 'a user who is') + ' no longer in the user list, and a device is only given to someone who is. Fix first: give ' + sn + ' to a current user, or unassign it, on its page.';
            break;
          case 'noUser':
            text = sn + ' would be left as Assigned with nobody to hold it, because the user is not put back. Fix first: give ' + sn + ' to a current user, or make it a spare, on its page.';
            break;
          case 'loan':
            text = s.field === 'person'
              ? sn + ' would be given to a user while it is a ' + (s.role || 'device that is not assigned') + ', and a loaner, spare or lab station is not lent in the tool (it becomes a personal device through Assign). Fix first: use Assign on ' + sn + '\u2019s page, or undo the later role change.'
              : sn + ' would go back to being a ' + want + ' while a user holds it, and a loaner, spare or lab station is not lent in the tool. Fix first: unassign ' + sn + ' on its page.';
            break;
          case 'unnumbered':
            text = s.field === 'number'
              ? sn + ' would get the number ' + want + ' back, but it is a ' + (s.role || 'device') + ' now, and only a loaner, lab station or kiosk holds a number. Fix first: change the role of ' + sn + ' on its page.'
              : sn + ' would go back to being a ' + want + ' while it holds the number ' + (s.number || '') + ', and only a loaner, lab station or kiosk holds a number. Fix first: clear the number of ' + sn + ' on its page.';
            break;
          case 'number':
            text = s.field === 'school'
              ? sn + ' would go back to ' + want + ', where ' + holder + ' already holds its number' + (s.number ? ' ' + s.number : '') + ', and a number belongs to one device at a school. Fix first: give ' + holder + ' another number, or set ' + sn + '\u2019s school by hand.'
              : sn + ' would get the number ' + want + ' back, but ' + holder + ' holds it now, and a number belongs to one device at a school. Fix first: give ' + holder + ' another number, or set ' + sn + '\u2019s number by hand.';
            break;
          case 'room':
            text = (s.field === 'role' ? sn + ' would go back to being a ' + s.kind + ', which needs a room, and it has none.' : sn + ' would lose its room, and a ' + s.kind + ' needs one.') + ' Fix first: type a room for ' + sn + ' on its page.';
            break;
          case 'deletedAgain':
            text = sn + ' was deleted again since, so this older delete is not the one that holds it now. Fix first: undo the newer delete instead (it is in the Log).';
            break;
          case 'school':
            text = s.field === 'inventory'
              ? sn + ' cannot come back: the School cell of its row in the Deleted_Devices tab ' + (want ? 'names ' + want + ', which is not in Management \u2192 Schools' : 'is blank') + ', and every device needs a school that exists. Fix first: an admin types a school code from Management \u2192 Schools in the School column of that row.'
              : sn + ' would go back to the school ' + want + ', which is not a school any more. Fix first: set the school of ' + sn + ' by hand on its page, or ask an admin to add the school again in Management \u2192 Schools.';
            break;
          case 'required':
            text = sn + ' would have no ' + s.field + ' after this Undo, and every device needs a school and a role. Fix first: set the ' + s.field + ' of ' + sn + ' by hand on its page.';
            break;
          case 'removed':
            text = sn + ' is not in the master record any more (an Undo of its Add took it out, or an admin removed it for good), and an Undo cannot bring it back. Fix first: add it again from Search if it is needed.';
            break;
          default:
            text = sn + ': ' + s.field + ' would break a rule if it went back.';
        }
        add(sn, s.field, s.why, text);
      });
    });
    return out;
  }

  // --- exports -----------------------------------------------------------------

  // The wide Log export (T09 rounds 26, 29, 30): one row per transaction and
  // device, an old and a new column for every field, in a fixed order so the
  // columns never move between exports. Hash columns follow the column they hash.
  // Each entry ends with the column's kind for the AI-safe file (see "AI-safe files" below): a coded kind keeps the values that fit
  // its code, 'free' (text a person typed or Google holds) is never kept, only its shape.
  var EXPORT_FIELDS = [
    ['Record', 'person', "Assigned user's email", 'free'], ['Record', 'role', 'Role', 'role'], ['Record', 'number', 'Number', 'number'],
    ['Record', 'school', 'School', 'school'], ['Record', 'room', 'Room', 'room:Device school'], ['Record', 'notes', 'Device notes', 'free'],
    ['Record', 'warrantyEnd', 'Warranty end', 'date'], ['Record', 'mac', 'MAC', 'mac'], ['Record', 'model', 'Model', 'model'], ['Record', 'inventory', 'In master record', 'inventory'],
    ['GAdmin', 'orgUnitPath', 'GAdmin OU', 'ou'], ['GAdmin', 'annotatedUser', 'GAdmin annotated user', 'free'],
    ['GAdmin', 'annotatedLocation', 'GAdmin annotated location', 'free'], ['GAdmin', 'annotatedAssetId', 'GAdmin asset ID', 'number'],
    ['GAdmin', 'notes', 'GAdmin notes', 'free'], ['GAdmin', 'deprovision', 'GAdmin deprovisioned', 'status'],
    // Added last (T63, rule 88), so no column of an earlier export moves.
    ['Record', 'name', 'Name', 'free'], ['Record', 'deliberateSpare', 'Deliberately a spare', 'enum:yes']
  ];

  // Columns: [name, hashed?, AI-safe kind]. A hashed column is followed by "<name> hash".
  var EXPORT_HEAD = [
    ['Transaction', 0, 'txid'], ['When', 0, 'datetime'], ["Technician's name", 1, 'free'], ["Technician's email", 1, 'free'], ['Action', 0, 'action'], ['Serial', 0, 'serial'],
    ['Device model', 0, 'model'], ['Device school', 0, 'school'], ['Role now', 0, 'role'], ['Number now', 0, 'number'],
    ["User's name", 1, 'free'], ["User's email", 1, 'free'], ["User's student or staff number", 1, 'free'], ['User type', 0, 'userrole'],
    ["User's school", 0, 'school'], ["User's grade", 0, 'grade'], ['Systems changed', 0, 'systems'], ['GAdmin result', 0, 'result']
  ];

  // rows: Log rows. look: { device(serial), person(email), techName(email) }.
  // hash(value) -> token. Returns { header: [...], rows: [[...]], kinds: [...] } with hash
  // columns; kinds is each column's AI-safe kind (aiSafeTable keeps only what fits it).
  function logWide(logRows, look, hash) {
    var header = [], kinds = [];
    EXPORT_HEAD.forEach(function (c) { header.push(c[0]); kinds.push(c[2]); if (c[1]) { header.push(c[0] + ' hash'); kinds.push('hash'); } });
    EXPORT_FIELDS.forEach(function (f) {
      header.push(f[2] + ' old'); kinds.push(f[3]);
      if (f[1] === 'person') { header.push(f[2] + ' old hash'); kinds.push('hash'); }
      header.push(f[2] + ' new'); kinds.push(f[3]);
      if (f[1] === 'person') { header.push(f[2] + ' new hash'); kinds.push('hash'); }
    });
    var groups = {};
    var order = [];
    logRows.forEach(function (r) {
      var k = r.txId + '|' + (r.serial || r.person || '');
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(r);
    });
    var out = order.map(function (k) {
      var rs = groups[k];
      var first = rs[0];
      var dev = (first.serial && look.device(first.serial)) || {};
      var email = first.person || '';
      rs.forEach(function (r) { if (r.field === 'person') email = r['new'] || r.old || email; });
      var p = email ? look.person(email) || { email: email } : {};
      var systems = {};
      var results = {};
      rs.forEach(function (r) { systems[r.system] = true; if (r.system === 'GAdmin') results[r.result] = true; });
      var name = p.firstName ? (p.firstName + ' ' + p.lastName) : '';
      var techName = look.techName(first.tech) || '';
      var vals = [
        [first.txId], [first.when], [techName, 1], [first.tech, 1], [first.action], [first.serial || ''],
        [dev.model || ''], [dev.school || ''], [dev.role || ''], [dev.number || ''],
        [name, 1], [p.email || '', 1], [p.secondId || '', 1], [p.role || ''], [p.school || ''], [p.grade || ''],
        [Object.keys(systems).sort().join(' + ')], [Object.keys(results).sort().join(', ')]
      ];
      var row = [];
      vals.forEach(function (v) { row.push(v[0]); if (v[1]) row.push(v[0] ? hash(v[0]) : ''); });
      EXPORT_FIELDS.forEach(function (f) {
        var hit = rs.filter(function (r) { return r.system === f[0] && r.field === f[1]; });
        var oldV = hit.length ? hit[0].old : '';
        var newV = hit.length ? hit[hit.length - 1]['new'] : '';
        row.push(oldV);
        if (f[1] === 'person') row.push(oldV ? hash(oldV) : '');
        row.push(newV);
        if (f[1] === 'person') row.push(newV ? hash(newV) : '');
      });
      return row;
    });
    return { header: header, rows: out, kinds: kinds };
  }

  // --- AI-safe files: an allow-list, not a scrub (review 2, B1) -------------------------------------------------------------
  // The legal rule: no student or staff personal data reaches an AI. Swapping known names for tokens inside free text cannot keep it
  // (a first name on its own, a username, an outside email, a phone number, a surname inside a hostname all slip through), so an
  // AI-safe file keeps only coded columns, and inside them only the values that fit their code. Everything else (device notes, rooms,
  // device names, flag and manual-user notes, Google Admin's annotated text and notes, a delete reason's wording, Last_Known, an
  // organizational unit nobody has made) becomes its shape (Core.shape: lengths and counts, never the words). A column with no
  // declared kind is free text, so a column added later is closed until someone opens it here. A "<x> hash" column holds a token and
  // is kept; the plaintext column in front of it is dropped.
  // ctx (the page's reads): { models: {name: 1} the models Google Admin and PDQ report, ous: {path: 1} and ouPatterns: [RegExp] the OUs
  //   the district's settings name, serials: {SERIAL: 1} the serials the record, the Deleted tab and the nightly copies hold, schools: {code: 1},
  //   flags: {name: 1}, rooms: {school: {roomKey: 1}} the rooms each school's list has (Rooms.keys), idLike(v): whether v is as long as a
  //   student number or staff ID }.
  var AI_DATETIME = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
  var AI_CATEGORY = /^(?:bulk:\s*)?(lost|broken|e-waste|other)\b/i;
  function has(set, key) { return !!set && Object.prototype.hasOwnProperty.call(set, key); }
  function ouKey(path) { return String(path == null ? '' : path).trim().toLowerCase().replace(/^\/+/, ''); }
  // Every action text the tool writes to the Log (each Store.tx and Actions.run label), plus the ones it builds from a fixed word: a Bulk
  // or Batch fix run, an Undo of any of them, a "(run n of m)" part, a summer step for one of the district's schools, an import.
  // app/test/ai-safe-actions-are-a-fixed-list.test.js reads the source and fails for a label that is missing here.
  var AI_ACTIONS = ['Assign', 'Unassign', 'Triangle swap', 'Swap', 'Swap out', 'Number', 'Change role', 'Fill in device', 'Delete', 'Undelete', 'Add device',
    'Edit room', 'Edit device notes', 'Edit warranty end', 'Move school', 'Edit model', 'Edit MAC', 'Edit name', 'Deliberately a spare', 'Edit device',
    'Clean deleted devices', 'Fill in Deleted_By', 'Write record to Google Admin', 'Retry Google Admin', 'Write records to Google Admin', 'Seen on the shelf',
    'Google Admin writes on', 'Google Admin writes off', 'Google Admin catch-up', 'Approve Google Admin writes', 'Reject Google Admin writes', 'Retry Google Admin writes', 'Warranty from Dell',
    'Add technician', 'Change technician', 'Remove technician', 'Add tech', 'Archive settings', 'Archive the master record', 'Audit flags', 'Hide finding',
    'Hide for a device', 'Hide for a person', 'Unhide finding', 'School calendar', 'School calendar step', 'People copy', 'District settings', 'School settings',
    'Save an export in Drive', 'Full exports: technicians', 'Full exports: admins', 'Change the hash key', 'Set flag', 'Flag note', 'Clear flag',
    'Import', 'Import assignments', 'Import devices', 'Import device assignments', 'Import students', 'Import staff', 'Remove old Log rows',
    'Add manual user', 'Remove manual user', 'Models', 'Remove for good', 'Summer checklist'];
  var aiActionSet = null;
  // Whether a Log action text is one the tool writes. ctx.schools names the district's schools (a summer step is run for one of them).
  function aiActionKnown(text, ctx) {
    if (!aiActionSet) {
      aiActionSet = {};
      var add = function (a) { aiActionSet[a] = 1; };
      AI_ACTIONS.forEach(add);
      Object.keys(Bulk.ACTIONS).forEach(function (k) { add('Bulk: ' + Bulk.ACTIONS[k]); add('Batch fix: ' + Bulk.ACTIONS[k]); });
    }
    var t = String(text).replace(/ \(run \d{1,4} of \d{1,4}\)$/, '').replace(/^(?:Undo )+/, '');
    if (has(aiActionSet, t)) return true;
    // A school's list of rooms (Rooms.js: "Rooms at NPS", "Undo Rooms at NPS", a run part): a fixed word and a school code the district's settings name.
    var r = /^Rooms at ([A-Z][A-Z0-9]{1,7})$/.exec(t);
    if (r) return has(ctx && ctx.schools, r[1]);
    var m = /^Summer: (.+), ([A-Z][A-Z0-9]{1,7})$/.exec(t);
    return !!m && has(ctx && ctx.schools, m[2]) && Rollover.STEPS.some(function (st) { return st.write && st.title === m[1]; });
  }
  // kind -> function (text, ctx) -> the text to keep, or null for "does not fit: shape it".
  var AI_KINDS = {
    hash: function (v) { return /^[A-Z2-9]{8}$/.test(v) ? v : null; },
    txid: function (v) { return /^tx-[A-Za-z0-9-]{1,40}$/.test(v) ? v : null; },
    // The Log's action text: only a text the tool itself writes (aiActionKnown). A typed word never sits in an action, and an older
    // row that does (a Bulk run once named its value) is not on the list, so it comes out as its shape.
    action: function (v, c) { return aiActionKnown(v, c) ? v : null; },
    // A Log field's name ("room", "flag note (OOD)"): a short plain word or two; the tool writes these, and nothing else is kept.
    field: function (v) { return /^[A-Za-z][A-Za-z0-9 :'\u2019()+\/\u2192-]{0,79}$/.test(v) ? v : null; },
    datetime: function (v) { return AI_DATETIME.test(v) ? v : null; },
    date: function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null; },
    // A serial the record, the Deleted tab or a nightly copy holds (ctx.serials). Anyone can type a serial for equipment, so a text
    // that merely looks like one ("ALBON-IPAD") is not kept.
    serial: function (v, c) { return /^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/.test(v) && !(c && c.idLike && c.idLike(v)) && has(c && c.serials, v.toUpperCase()) ? v : null; },
    school: function (v, c) { return has(c && c.schools, v) ? v : null; },
    schools: function (v, c) { return v.split(/[\s,]+/).filter(String).every(function (x) { return has(c && c.schools, x); }) ? v : null; },
    role: function (v) { return isRole(v) ? v : null; },
    userrole: function (v) { return /^(student|staff|technician|admin|tech)$/.test(v) ? v : null; },
    // A number is a role's letter and digits ("L7", "S12", "R3": the district's numbering) or a kiosk's "K-" and a place code that holds a
    // digit ("K-CAF01"). A word that fits validNumber (a typed lab station, a kiosk's "K-ALBON" or a Google Asset ID) is not kept.
    number: function (v, c) {
      if (!validNumber(v) || (c && c.idLike && c.idLike(v))) return null;
      return /^(?:L|R|S)\d{1,4}$/.test(v) || /^K-(?=[A-Z0-9-]*\d)[A-Z0-9-]{1,10}$/.test(v) ? v : null;
    },
    model: function (v, c) { return has(c && c.models, v) ? v : null; },
    mac: function (v) { return /^[0-9A-Fa-f]{2}(?:[:-]?[0-9A-Fa-f]{2}){5}$/.test(v) ? v : null; },
    grade: function (v) { return /^(?:K|PK|\d{1,2})$/i.test(v) ? v : null; },
    count: function (v) { return /^\d{1,7}$/.test(v) ? v : null; },
    // An OU the district's own settings name (Management → Schools: the staff, transition and role OUs, and the class-year pattern
    // with any year). An OU Google has but the settings do not name (one made for a single person) is not kept.
    ou: function (v, c) {
      if (has(c && c.ous, ouKey(v))) return v;
      var pats = (c && c.ouPatterns) || [];
      for (var i = 0; i < pats.length; i++) if (pats[i].test(v)) return v;
      return null;
    },
    systems: function (v) { return /^[A-Z][A-Za-z]{1,20}(?: \+ [A-Z][A-Za-z]{1,20}){0,5}$/.test(v) ? v : null; },
    result: function (v) { return /^[a-z]{2,20}(?:, [a-z]{2,20}){0,5}$/.test(v) ? v : null; },
    status: function (v) { return /^[A-Z_]{2,30}$/.test(v) ? v : null; },
    flagname: function (v, c) { return has(c && c.flags, v) ? v : null; },
    // A room (kind 'room:<the column that holds its school>'): kept only when it is on that school's list of rooms (Rooms.js) and reads as a
    // room code (a short code with a number, like "Room 204"), since a person may type a teacher's name into a room (rule 24). A school
    // with no list, or a room off the list, gives only the shape.
    room: function (v, c, school) {
      var list = c && c.rooms && has(c.rooms, school) ? c.rooms[school] : null;
      return list && has(list, Core.roomKey(v)) && Core.roomLooksLikeCode(v) ? v : null;
    },
    // The master-record line of a delete or an undelete: only the word and the reason's category, never the reason's own words.
    inventory: function (v) {
      if (v === 'in') return v;
      var m = /^(deleted|removed)(?:: (lost|broken|e-waste|other)\b)?/.exec(v);
      return m ? m[1] + (m[2] ? ': ' + m[2] : '') : null;
    },
    // A delete reason: lost, broken, e-waste or other; what the technician wrote after it is not kept.
    reason: function (v) { var m = AI_CATEGORY.exec(v); return m ? m[1].toLowerCase() : null; }
  };
  // What an AI-safe file says of a value it does not keep: that there is text, and a length band. The exact length and the counts of
  // letters and digits would still tell one person's text from another's, and a list of names with school and grade could be matched
  // on them (review 3, m5).
  function aiShape(v) {
    var n = String(v).length;
    return '<text, ' + (n <= 20 ? 'up to 20 chars' : n <= 80 ? '21 to 80 chars' : 'over 80 chars') + '>';
  }
  /**
   * One value of an AI-safe file.
   * @param {string} kind a key of AI_KINDS, 'enum:a|b|c', or anything else (free text)
   * @param {*} value
   * @param {Object} ctx see above
   * @param {string=} school the school of the row, for kind 'room' (aiSafeTable looks it up from the column the kind names)
   * @return {string} the value when it is coded and fits its code, else its shape
   */
  function aiValue(kind, value, ctx, school) {
    var v = value == null ? '' : String(value);
    if (v === '') return '';
    var keep = null;
    if (AI_KINDS[kind] && Object.prototype.hasOwnProperty.call(AI_KINDS, kind)) keep = AI_KINDS[kind](v, ctx, school);
    else if (/^enum:/.test(String(kind))) keep = String(kind).slice(5).split('|').indexOf(v) >= 0 ? v : null;
    return keep === null || keep === undefined ? aiShape(v) : keep;
  }
  /** The AI-safe kind of a Log field's old or new value (the kind the wide Log export gives that column), 'free' when it is none of them. */
  function aiFieldKind(system, field) {
    for (var i = 0; i < EXPORT_FIELDS.length; i++) if (EXPORT_FIELDS[i][0] === system && EXPORT_FIELDS[i][1] === field) return EXPORT_FIELDS[i][3];
    return 'free';
  }
  // The kinds of the Management tables' columns (exportTable); a column not named here is free text. Person columns are hashed
  // by the caller, so their plaintext is dropped and they need no kind.
  var AI_COLUMNS = {
    Devices: { Serial: 'serial', School: 'school', Role: 'role', Number: 'number', Model: 'model', Warranty_End: 'date', Mac: 'mac', Updated: 'datetime', Deliberate_Spare: 'enum:yes', Room: 'room:School' },
    Deleted_Devices: { Serial: 'serial', School: 'school', Role: 'role', Number: 'number', Model: 'model', Warranty_End: 'date', Mac: 'mac', Updated: 'datetime', Room: 'room:School',
      Deleted: 'datetime', Reason: 'reason', Tx_Id: 'txid', Deliberate_Spare: 'enum:yes' },
    People: { Role: 'userrole', Grade: 'grade', Grade_Source: 'enum:IIQ|guessed', School: 'school', School_Source: 'enum:IIQ|GAdmin OU|manual', Transition: 'enum:yes',
      Suspended: 'enum:yes', Org_Unit: 'ou', Last_Login: 'datetime', In_Iiq: 'enum:yes', Refreshed: 'datetime', Kind: 'enum:manual' },
    Former_People: { Role: 'userrole', School: 'school', Grade: 'grade', Removed: 'datetime' },
    Techs: { Role: 'userrole', Home_Schools: 'schools', Batch_Fix: 'enum:none|mine|move|district|mine move|mine district|move district|mine move district' },
    Person_Flags: { Flag: 'flagname', Set_At: 'datetime' },
    Models: { Model: 'model', Devices: 'count', Kind: 'enum:ChromeOS|Windows|Other', Auto_Update_End: 'date',
      Source: 'enum:Google Admin|Google Admin (most of its devices)|Typed in|Missing|Not ChromeOS: no auto update date' }
  };
  /**
   * A table as an AI-safe file holds it.
   * @param {{header: string[], rows: Array<Array<*>>, kinds: string[]}} table kinds: one per column (a missing one is free text)
   * @param {Object} ctx
   * @return {{header: string[], rows: string[][]}}
   */
  function aiSafeTable(table, ctx) {
    var drop = {}, kinds = table.kinds || [];
    table.header.forEach(function (h, i) { if (/ hash$/.test(h)) drop[i - 1] = true; });
    kinds.forEach(function (k, i) { if (k === 'omit') drop[i] = true; }); // a column an AI-safe file does not carry at all, not even as a shape
    var keep = [];
    table.header.forEach(function (h, i) { if (!drop[i]) keep.push(i); });
    // A room's kind names the column that holds its school ('room:School'): the value is looked up in the same row.
    var schoolAt = kinds.map(function (k) { var m = /^room:(.+)$/.exec(String(k)); return m ? table.header.indexOf(m[1]) : -1; });
    return {
      header: keep.map(function (i) { return table.header[i]; }),
      rows: table.rows.map(function (row) {
        return keep.map(function (i) {
          var hashed = / hash$/.test(table.header[i]);
          if (!hashed && /^room:/.test(String(kinds[i]))) return aiValue('room', row[i], ctx, schoolAt[i] >= 0 ? String(row[schoolAt[i]] == null ? '' : row[schoolAt[i]]) : '');
          return aiValue(hashed ? 'hash' : kinds[i], row[i], ctx);
        });
      })
    };
  }

  function csv(table) {
    var cell = function (v) {
      var s = String(v == null ? '' : v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // never a formula when opened in a spreadsheet (a leading tab or CR counts too)
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return [table.header].concat(table.rows).map(function (r) { return r.map(cell).join(','); }).join('\r\n') + '\r\n';
  }

  // An 8-character token from a keyed hash's bytes (AI-safe exports, T09 round 24).
  var B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function token8(bytes) {
    var out = '';
    for (var i = 0; i < 8; i++) out += B32.charAt((((bytes[i] % 256) + 256) % 256) % 32);
    return out;
  }

  return {
    ROLES: ROLES, NUMBER_PREFIX: NUMBER_PREFIX, RECORD_FIELDS: RECORD_FIELDS, GADMIN_FIELDS: GADMIN_FIELDS, GOOGLE_FEEDS: GOOGLE_FEEDS, googleFieldsFor: googleFieldsFor,
    HISTORY_HEAD: HISTORY_HEAD, EXPORT_FIELDS: EXPORT_FIELDS,
    isRole: isRole, isLoaner: isLoaner, numbered: numbered, normaliseNumber: normaliseNumber, numberKey: numberKey, validNumber: validNumber, numberFits: numberFits, roleOfNumber: roleOfNumber, holderOf: holderOf,
    nextFreeNumber: nextFreeNumber, numberAtSchool: numberAtSchool, rangeNotes: rangeNotes, rangeNote: rangeNote, missingNumbers: missingNumbers, rangeText: rangeText, prefixOf: prefixOf, diff: diff, deviceFaults: deviceFaults, faultText: faultText, gadminTarget: gadminTarget, staffOuNote: staffOuNote, ouNote: ouNote, adText: adText, shortName: shortName,
    historyLine: historyLine, phrase: phrase, parseHistory: parseHistory, notesWithHistory: notesWithHistory,
    deviceNotesPart: deviceNotesPart, undoPlan: undoPlan, undoRefusals: undoRefusals, logWide: logWide,
    aiSafeTable: aiSafeTable, aiValue: aiValue, aiFieldKind: aiFieldKind, AI_COLUMNS: AI_COLUMNS, ouKey: ouKey, csv: csv, token8: token8
  };
})();
