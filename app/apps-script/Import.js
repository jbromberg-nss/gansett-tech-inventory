// Management → Import (T28): new devices from a pasted CSV, a file picked on this
// computer, or a file in the tech-inventory-imports folder in Drive.
// Preview first: each row is New, Already in the record, or a Problem. Import
// adds every New row as one transaction, so the Log shows one entry with a
// count and one Undo removes the whole import.
//
// Defaults chosen here (T28 still open; each is one place below): school and
// role are required (a blank one is a problem row, T46); a room is required for
// a kiosk, equipment and a desktop; a serial already in the record is
// skipped, not updated; an assigned user's email makes the device theirs; at
// most 300 rows a run (GAdmin is checked per device inside 6 minutes).
var Import = {
  MAX_ROWS: 300,

  // The imports folder, next to the master record in Drive (made when first looked at).
  // An admin picks a file there on Management → Import; nothing is read on a schedule.
  FOLDER: 'tech-inventory-imports',
  FILE_RE: /\.(csv|tsv|txt)$/i,
  MAX_BYTES: 1000000,
  MAX_FILES: 50,

  // The .csv, .tsv and .txt files in the imports folder, newest first.
  files: function () {
    var out = [], it = Archive.folder(Import.FOLDER, true).getFiles();
    while (it.hasNext()) {
      var f = it.next();
      if (Import.FILE_RE.test(f.getName())) out.push({ id: f.getId(), name: f.getName(), size: f.getSize(), updated: f.getLastUpdated().toISOString() });
    }
    out.sort(function (a, b) { return a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0; });
    return { folder: Import.FOLDER, files: out.slice(0, Import.MAX_FILES), more: Math.max(0, out.length - Import.MAX_FILES) };
  },

  // One file's text, only from the imports folder (never any other Drive file).
  read: function (id) {
    var folder = Archive.folder(Import.FOLDER, false), hit = null;
    var it = folder ? folder.getFiles() : null;
    while (it && it.hasNext()) { var f = it.next(); if (f.getId() === String(id)) hit = f; }
    if (!hit || !Import.FILE_RE.test(hit.getName())) throw Debug.userError('That file is not in the ' + Import.FOLDER + ' folder.');
    if (hit.getSize() > Import.MAX_BYTES) throw Debug.userError(hit.getName() + ' is over ' + Math.round(Import.MAX_BYTES / 1000000) + ' MB. Split it.');
    return { name: hit.getName(), text: hit.getBlob().getDataAsString('UTF-8') };
  },

  // Header names the file may use, matched without case, spaces or punctuation.
  COLUMNS: {
    serial: ['serial', 'serialnumber', 'servicetag', 'tag'],
    model: ['model', 'description', 'product'],
    school: ['school', 'building', 'site'],
    role: ['role', 'use'],
    room: ['room', 'location'],
    number: ['number', 'loaner', 'loanernumber', 'station'],
    warrantyEnd: ['warrantyend', 'warranty', 'warrantyexpires', 'warrantyenddate'],
    mac: ['mac', 'macaddress', 'wifimac'],
    email: ['email', 'user', 'assigneduser', 'assigneduseremail', 'assignedto']
  },

  // RFC 4180-ish: commas or tabs, quotes with "" inside, CRLF or LF.
  parse: function (text) {
    text = String(text || '').replace(/^﻿/, '');
    var sep = text.split(/\r?\n/)[0].indexOf('\t') >= 0 ? '\t' : ',';
    var rows = [], row = [], cell = '', quoted = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"' && cell === '') quoted = true;
      else if (ch === sep) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (c) { return String(c).trim(); }); });
  },

  // Rows as records, keyed by the COLUMNS names. Unknown headers are listed.
  records: function (text) {
    var rows = Import.parse(text);
    if (!rows.length) return { records: [], unknown: [], missing: ['serial', 'school'] };
    var key = function (h) { return String(h).toLowerCase().replace(/[^a-z]/g, ''); };
    var at = {}, unknown = [];
    rows[0].forEach(function (h, i) {
      var k = key(h);
      var name = Object.keys(Import.COLUMNS).filter(function (c) { return Import.COLUMNS[c].indexOf(k) >= 0; })[0];
      if (name && !(name in at)) at[name] = i; else if (String(h).trim()) unknown.push(String(h).trim());
    });
    var missing = ['serial', 'school'].filter(function (c) { return !(c in at); });
    var recs = rows.slice(1).map(function (r, n) {
      var rec = { line: n + 2 };
      Object.keys(at).forEach(function (c) { rec[c] = String(r[at[c]] || '').trim(); });
      return rec;
    });
    return { records: recs, unknown: unknown, missing: missing };
  },

  // A batch's warranty end (T08, jbromberg): laptops bought together expire on
  // the same day and share the last few characters of their service tags. The
  // date is offered only when every other device with the same last
  // BATCH_CHARS characters (and the same model, where both have one) agrees.
  BATCH_CHARS: 3,
  batchDate: function (serial, model, devices) {
    var n = Import.BATCH_CHARS;
    serial = String(serial || '');
    if (serial.length < n + 2) return null;
    var tail = serial.slice(-n), m = String(model || '').toLowerCase();
    var same = (devices || []).filter(function (d) {
      if (!d.warrantyEnd || d.serial === serial || String(d.serial).slice(-n) !== tail) return false;
      var dm = String(d.model || '').toLowerCase();
      return !m || !dm || dm === m;
    });
    if (!same.length) return null;
    var date = same[0].warrantyEnd;
    if (same.some(function (d) { return d.warrantyEnd !== date; })) return null;
    return { date: date, from: same[0].serial, n: same.length };
  },

  // The preview, worked out against the record as it is now. Numbers for
  // numbered roles are given out in file order, after the record's own.
  plan: function (text, ctx) {
    var got = Import.records(text);
    if (got.missing.length) return { ok: false, message: 'The file needs a ' + got.missing.join(' and a ') + ' column.', unknown: got.unknown };
    if (got.records.length > Import.MAX_ROWS) return { ok: false, message: 'At most ' + Import.MAX_ROWS + ' rows a run; this file has ' + got.records.length + '. Split it.' };
    var deleted = Views.byKey(Store.read('Deleted_Devices'), 'serial');
    var working = ctx.devices.slice();
    var seen = {};
    var rows = got.records.map(function (r) {
      var serial = Actions.serial(r.serial || '');
      var school = Core.SCHOOLS.filter(function (s) { return s.toLowerCase() === String(r.school || '').toLowerCase(); })[0] || '';
      var role = String(r.role || '').toLowerCase().replace(/[^a-z]/g, '');
      var roleKey = Plan.ROLES.filter(function (k) { return k.replace(/[^a-z]/g, '') === role; })[0] || role;
      var email = Actions.email(r.email || '');
      var out = { line: r.line, serial: serial, school: school, role: roleKey, model: r.model || '', room: Core.cleanRoom(r.room), email: email,
        warrantyEnd: r.warrantyEnd || '', mac: Actions.mac(r.mac), status: 'new', problem: '' };
      if (r.mac && !out.mac) { out.status = 'problem'; out.problem = 'The MAC is not 12 hex digits.'; }
      function problem(text) { out.status = 'problem'; out.problem = text; return out; }
      if (!/^[A-Z0-9-]{4,30}$/.test(serial)) return problem('The serial must be 4 to 30 letters, digits or dashes.');
      if (seen[serial]) return problem('Also on line ' + seen[serial] + '.');
      seen[serial] = r.line;
      if (ctx.bySerial[serial]) { out.status = 'already'; return out; }
      if (deleted[serial]) return problem('Deleted before: undelete it from its page instead.');
      if (!school) return problem('School must be one of ' + Core.SCHOOLS.join(', ') + '.');
      if (email) {
        if (!ctx.people[email]) return problem('No user ' + email + ' in the user list.');
        out.role = 'assigned';
      } else if (!role) return problem('Role is required: ' + Plan.ROLES.filter(function (k) { return k !== 'assigned'; }).join(', ') + ' (or an assigned user\'s email).');
      else if (!Plan.isRole(out.role) || out.role === 'assigned') return problem('Role must be one of ' + Plan.ROLES.filter(function (k) { return k !== 'assigned'; }).join(', ') + '.');
      var needs = !out.room && (Core.roomWhy({ role: out.role }, null) || Core.roomWhy({ role: out.role }, Actions.pdqRow(ctx, serial)));
      if (needs) return problem('Room is required: a ' + needs + ' needs one.');
      if (out.warrantyEnd && !/^\d{4}-\d\d-\d\d$/.test(out.warrantyEnd)) {
        var d = new Date(out.warrantyEnd);
        if (isNaN(d.getTime())) return problem('Warranty end is not a date.');
        out.warrantyEnd = d.toISOString().slice(0, 10);
      }
      if (Plan.numbered(out.role)) {
        out.number = Plan.normaliseNumber(out.role, r.number) || Plan.nextFreeNumber(out.role, school, working);
        if (out.number && working.some(function (o) { return o.school === school && o.number === out.number; })) return problem(out.number + ' is already on another device at ' + school + '.');
      } else out.number = '';
      if (!out.warrantyEnd) {
        var b = Import.batchDate(serial, out.model, working);
        if (b) { out.warrantyEnd = b.date; out.warrantyFrom = b.from; }
      }
      working.push({ serial: serial, school: school, role: out.role, number: out.number, model: out.model, warrantyEnd: out.warrantyEnd });
      return out;
    });
    var count = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
    return { ok: true, rows: rows, unknown: got.unknown, counts: { 'new': count('new'), already: count('already'), problem: count('problem') } };
  },

  preview: function (text) {
    return Import.plan(text, Actions.context());
  },

  run: function (tech, text) {
    var news = function (p) { return p.rows.filter(function (r) { return r.status === 'new'; }); };
    // A bulk action: a copy of the whole master record before and/or after (T42).
    return Archive.around(tech, 'Import', function () {
      var p = Import.plan(text, Actions.context());
      return !!(p.ok && news(p).length);
    }, function () {
      return Actions.run(tech, 'Import', null, function (ctx) {
        var p = Import.plan(text, ctx);
        if (!p.ok) return p;
        var add = news(p);
        if (!add.length) return { ok: false, message: 'Nothing new to import.' };
        return add.map(function (r) {
          return { before: null, after: {
            serial: r.serial, school: r.school, role: r.role, person: r.email || '', room: r.room,
            model: String(r.model).slice(0, 80), notes: '', warrantyEnd: r.warrantyEnd, mac: r.mac || '', updated: ''
          } };
        });
      });
    });
  }
};
