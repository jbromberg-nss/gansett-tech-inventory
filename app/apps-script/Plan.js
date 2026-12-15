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
  // and the export list them.
  var RECORD_FIELDS = ['person', 'role', 'number', 'school', 'room', 'model', 'notes', 'warrantyEnd', 'repair', 'lent', 'mac'];

  // GAdmin fields the tool writes (T08), with the Directory API names.
  var GADMIN_FIELDS = ['orgUnitPath', 'annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes'];

  var HISTORY_HEAD = '--- history ---';
  var NOTES_LIMIT = 500;

  function isRole(role) { return ROLES.indexOf(role) >= 0; }
  function numbered(role) { return Object.prototype.hasOwnProperty.call(NUMBER_PREFIX, role); }

  // What a tech typed in the Number box, as it is stored: upper case, no spaces;
  // bare digits take the role's prefix ("7" -> "L7"), a kiosk's place code takes
  // "K-" ("caf1" -> "K-CAF1"). Returns '' for an empty box.
  function normaliseNumber(role, typed) {
    var n = String(typed == null ? '' : typed).trim().toUpperCase().replace(/\s+/g, '');
    if (!n) return '';
    var prefix = NUMBER_PREFIX[role] || '';
    if (/^\d+$/.test(n)) return prefix + n;
    if (role === 'kiosk' && n.indexOf('K-') !== 0) return 'K-' + n;
    return n;
  }

  function validNumber(number) {
    return /^[A-Z0-9][A-Z0-9-]{0,11}$/.test(number);
  }

  // The lowest free number for a role at a school: L1, L2... (kiosks have
  // place codes, so they get no suggestion).
  function nextFreeNumber(role, school, devices) {
    var prefix = NUMBER_PREFIX[role];
    if (!prefix || role === 'kiosk') return '';
    var used = {};
    devices.forEach(function (d) {
      if (d.school === school && d.role === role && d.number) used[d.number] = true;
    });
    for (var n = 1; n < 10000; n++) if (!used[prefix + n]) return prefix + n;
    return '';
  }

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

  // What the tool writes to GAdmin for a record (T08, ADR-0004). orgUnitPath
  // is null when no OU rule covers the device yet (T14's OU table): the tool
  // then leaves the OU alone.
  function gadminTarget(device, person) {
    return {
      orgUnitPath: Core.ouFor(device, person, typeof Settings !== 'undefined' ? String(Settings.get('OOD_OU') || '').trim() : ''),
      annotatedUser: Core.annotatedUser(person),
      annotatedLocation: Core.annotatedLocation(device, person),
      annotatedAssetId: device.number || ''
    };
  }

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
  function phrase(action, changes, people) {
    var parts = [];
    var by = {};
    changes.forEach(function (c) { by[c.field] = c; });
    if (by.inventory) return by.inventory['new'] === 'in' ? 'Restored to inventory' : 'Deleted (' + by.inventory['new'].replace(/^archived:?\s*/, '') + ')';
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
    if (by.repair) parts.push(by.repair['new'] ? 'Sent for repair' : 'Back from repair');
    if (by.lent) parts.push(by.lent['new'] ? 'Lent as a repair loaner' : 'Repair loaner returned');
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
  //   current      serial -> current record, or { archived: true, record } for a deleted device
  //   devices      every record in inventory (for knock-on checks)
  // Returns { devices: [{ serial, back: [{field, from, to}], skipped: [{field, now, by, when}],
  //           inventory: 'restore'|'archive'|null }], knockOns: [{ serial, person, text }] }.
  function undoPlan(txRows, laterRows, current, devices, onlySerial) {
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
      var item = { serial: serial, back: [], skipped: [], inventory: null };
      var cur = current[serial] || null;
      var archived = !!(cur && cur.archived);
      var rec = cur ? (archived ? cur.record : cur) : null;
      bySerial[serial].forEach(function (r) {
        if (r.field === 'inventory') {
          var nowIn = !!cur && !archived;
          var wasIn = r.old === 'in';
          if (wasIn && !nowIn && archived) item.inventory = 'restore';
          else if (!wasIn && nowIn) item.inventory = 'archive';
          else item.skipped.push({ field: 'inventory', now: nowIn ? 'in' : 'archived', by: '', when: '' });
          return;
        }
        var now = rec ? String(rec[r.field] == null ? '' : rec[r.field]) : '';
        var later = laterRows.filter(function (l) { return l.serial === serial && l.system === 'Record' && l.field === r.field; });
        if (now === r['new'] && !later.length) {
          item.back.push({ field: r.field, from: r['new'], to: r.old });
          if (r.field === 'person' && r.old) gaining[r.old] = serial;
        } else {
          var last = later[later.length - 1] || {};
          item.skipped.push({ field: r.field, now: now, by: last.tech || '', when: last.when || '' });
        }
      });
      plan.devices.push(item);
    });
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

  // --- exports -----------------------------------------------------------------

  // The wide Log export (T09 rounds 26, 29, 30): one row per transaction and
  // device, an old and a new column for every field, in a fixed order so the
  // columns never move between exports. Hash columns follow the column they hash.
  var EXPORT_FIELDS = [
    ['Record', 'person', "Assigned user's email"], ['Record', 'role', 'Role'], ['Record', 'number', 'Number'],
    ['Record', 'school', 'School'], ['Record', 'room', 'Room'], ['Record', 'notes', 'Device notes'],
    ['Record', 'warrantyEnd', 'Warranty end'], ['Record', 'repair', 'In repair'], ['Record', 'lent', 'Lent out'], ['Record', 'mac', 'MAC'], ['Record', 'model', 'Model'], ['Record', 'inventory', 'In master record'],
    ['GAdmin', 'orgUnitPath', 'GAdmin OU'], ['GAdmin', 'annotatedUser', 'GAdmin annotated user'],
    ['GAdmin', 'annotatedLocation', 'GAdmin annotated location'], ['GAdmin', 'annotatedAssetId', 'GAdmin asset ID'],
    ['GAdmin', 'notes', 'GAdmin notes'], ['GAdmin', 'deprovision', 'GAdmin deprovisioned']
  ];

  // Columns: [name, hashed?]. A hashed column is followed by "<name> hash".
  var EXPORT_HEAD = [
    ['Transaction'], ['When'], ["Technician's name", 1], ["Technician's email", 1], ['Action'], ['Serial'],
    ['Device model'], ['Device school'], ['Role now'], ['Number now'],
    ["User's name", 1], ["User's email", 1], ["User's student or staff number", 1], ['User type'],
    ["User's school"], ["User's grade"], ['Systems changed'], ['GAdmin result']
  ];

  // rows: Log rows. look: { device(serial), person(email), techName(email) }.
  // hash(value) -> token. Returns { header: [...], rows: [[...]] } with hash
  // columns; free-text scrubbing is the caller's (it knows every name).
  function logWide(logRows, look, hash) {
    var header = [];
    EXPORT_HEAD.forEach(function (c) { header.push(c[0]); if (c[1]) header.push(c[0] + ' hash'); });
    EXPORT_FIELDS.forEach(function (f) {
      header.push(f[2] + ' old');
      if (f[1] === 'person') header.push(f[2] + ' old hash');
      header.push(f[2] + ' new');
      if (f[1] === 'person') header.push(f[2] + ' new hash');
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
    return { header: header, rows: out };
  }

  // Drops the plaintext column before every "<name> hash" column (the AI-safe export).
  function aiSafeColumns(table) {
    var drop = {};
    table.header.forEach(function (h, i) { if (/ hash$/.test(h)) drop[i - 1] = true; });
    var keep = function (row) { return row.filter(function (v, i) { return !drop[i]; }); };
    return { header: keep(table.header), rows: table.rows.map(keep) };
  }

  // A function that replaces every known value (names, emails, numbers) inside
  // free text with "[token]", in one pass. known: [{ value, token }]. Longer
  // values win ("Max Chilton" over a shorter match at the same place); a number
  // only matches on its own, never inside a longer run of digits.
  function scrubber(known) {
    var map = {};
    var vals = [];
    known.forEach(function (k) {
      var v = String(k.value || '').trim();
      if (v.length < 3 || Object.prototype.hasOwnProperty.call(map, v.toLowerCase())) return;
      map[v.toLowerCase()] = k.token;
      vals.push(v);
    });
    if (!vals.length) return function (t) { return String(t == null ? '' : t); };
    vals.sort(function (a, b) { return b.length - a.length; });
    var re = new RegExp(vals.map(function (v) {
      var e = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return /^\d+$/.test(v) ? '(?<![0-9])' + e + '(?![0-9])' : e;
    }).join('|'), 'gi');
    return function (text) {
      var str = String(text == null ? '' : text);
      return str ? str.replace(re, function (m) { return '[' + map[m.toLowerCase()] + ']'; }) : str;
    };
  }

  function csv(table) {
    var cell = function (v) {
      var s = String(v == null ? '' : v);
      if (/^[=+\-@]/.test(s)) s = "'" + s; // never a formula when opened in a spreadsheet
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
    ROLES: ROLES, NUMBER_PREFIX: NUMBER_PREFIX, RECORD_FIELDS: RECORD_FIELDS, GADMIN_FIELDS: GADMIN_FIELDS,
    HISTORY_HEAD: HISTORY_HEAD, EXPORT_FIELDS: EXPORT_FIELDS,
    isRole: isRole, numbered: numbered, normaliseNumber: normaliseNumber, validNumber: validNumber,
    nextFreeNumber: nextFreeNumber, diff: diff, gadminTarget: gadminTarget, shortName: shortName,
    historyLine: historyLine, phrase: phrase, parseHistory: parseHistory, notesWithHistory: notesWithHistory,
    deviceNotesPart: deviceNotesPart, undoPlan: undoPlan, logWide: logWide, aiSafeColumns: aiSafeColumns,
    scrubber: scrubber, csv: csv, token8: token8
  };
})();
