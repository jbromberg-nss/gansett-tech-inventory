// District: the values that differ from one district to the next (2026-12-15).
//
// The real values live in the master record's District tab (Setting, Value,
// Meaning), so no district's own data sits in the code or the public repo, and
// no second file holds district data: the master record is the one file agents
// never open. With no rows there yet, the sample values below are used: the
// demo, the tests and a fresh copy run on them. Admins change the values on
// Management → District, which fills the tab the first time. Locally,
// real-data/district.json (gitignored) fills the tab in the preview.
//
// Each execution reads the values once (District.begin(), which beginExecution_ in Gate.js calls first in every
// page call, trigger and doGet), through a 10-minute script cache. The cache holds only what the tab itself said.
//
// The sample values are for a tab with no rows (the documented sample mode: a fresh copy, the demo, the tests). A READ that
// fails is no such tab: it is tried again and then fails the call with a message (Store.readSettings), so an execution never
// runs on samples because Sheets was slow, and a save never writes samples over the real settings (round 2 architecture review M2).

var DISTRICT_TAB_ = 'District';
var DISTRICT_CACHE_KEY_ = 'district-settings-v2';
var DISTRICT_NOW_ = null; // this execution's values

var District = {
  FIELDS: [
    { key: 'emailDomain', label: 'Email domain', kind: 'domain', sample: 'nssk12.org',
      meaning: 'Technicians sign in with an address at this domain, and only addresses here count as district people.' },
    { key: 'studentDigits', label: 'Student number digits', kind: 'digits', sample: '6',
      meaning: 'How many digits a student number has: one number, or a range such as 6-7. Audit lists IIQ student numbers of another length, and a PDQ user name of this length counts as a student.' },
    { key: 'staffDigits', label: 'Staff ID digits', kind: 'digits', sample: '4',
      meaning: 'How many digits a staff ID has: one number, or a range such as 4-5. Audit lists IIQ staff IDs of another length.' },
    { key: 'staffOuWords', label: 'Staff OU names', kind: 'words', sample: 'Faculty, Staff, Admin', later: true,
      meaning: 'Words an OU\u2019s name starts with when it holds staff devices, separated by commas, at any level (a name that starts with Faculty, Staff or Admin). Audit\u2019s person-and-device check uses them, with each school\u2019s own staff OU, to tell a staff Chromebook from a student\u2019s.' },
    { key: 'spareText', label: 'Spare annotated user', kind: 'text', sample: 'Spare from Class of <class year>', later: true, blankOk: true,
      meaning: 'The annotated user the summer step writes in Google Admin on a spare handed back by a leaving class, until it is assigned again. <class year> becomes the class\u2019s year. Blank writes nothing.' },
    { key: 'quietFrom', label: 'Quiet window starts', kind: 'monthday', sample: '06-20', later: true,
      meaning: 'The month and day, such as 06-20. From here to the end date no Audit check about use fires (idle, unused, off the network, spare in use, never signed in): summer is quiet. The end date also marks the start of the new school year for the summer checklist. Once a school calendar is loaded (the Calendar tab), its last day and first day set the quiet window instead, and these two dates are used only for years the calendar does not cover.' },
    { key: 'quietTo', label: 'Quiet window ends', kind: 'monthday', sample: '09-01', later: true,
      meaning: 'The month and day, such as 09-01, on which Audit checks about use start firing again. A loaded school calendar replaces it for the years it covers.' },
    { key: 'exportsFolder', label: 'Exports folder', kind: 'folderId', sample: '', later: true, blankOk: true,
      meaning: 'The Google Drive folder (its ID, or the address you see when you open it) where Export \u2192 Save in Drive puts files. It sits outside the folder that holds the master record. Each file is shared with the technician who saved it, and a full file (with names) also with the people below. Blank: the tool makes a folder called tech-inventory-exports in the tool account\u2019s own Drive the first time and fills this in.' },
    { key: 'aiExportsFolder', label: 'AI-safe exports folder', kind: 'folderId', sample: '', later: true, blankOk: true,
      meaning: 'A separate Drive folder for AI-safe files (hashes, no names), never the same folder as the Exports folder. Technicians only read it. Blank: the tool makes tech-inventory-exports-ai-safe in the tool account\u2019s own Drive the first time, shares it with the technicians, and fills this in. Nothing is exported by itself: a file is saved only when a technician asks.' },
    { key: 'exportViewers', label: 'Who may open named exports', kind: 'emails', sample: '', later: true, blankOk: true,
      meaning: 'District email addresses (at the email domain above; an outside address is refused), separated by commas, that may open every full export (a file with names and emails) saved in Drive, besides the technician who saved it. Blank: nobody else.' },
    // Google Admin writes (T75, T79, ADR-0005 rules 71, 72, 90). All four are "later": a District tab saved before them uses the samples.
    { key: 'bigRun', label: 'Big change from (devices)', kind: 'count', sample: '25', min: 1, max: 1000, later: true,
      meaning: 'A change to more devices than this (Bulk, Import, the summer steps, any action) is saved at once and Google Admin catches up in the background; a change to this many or fewer writes at once. The progress bar at the top of the page shows how far it has got.' },
    { key: 'failStop', label: 'Failed writes before Google Admin writes switch off', kind: 'count', sample: '5', min: 1, max: 100, later: true,
      meaning: 'After this many Google Admin writes fail in a row, the tool switches Google Admin writes off by itself, says so on Management \u2192 Status and emails the alert addresses. Technicians keep working; only Google Admin waits.' },
    { key: 'needApproval', label: 'Google Admin writes need approval', kind: 'yesno', sample: 'no', later: true,
      meaning: 'yes: until the day after the first live run plus 7 days, nothing is written to Google Admin until an admin approves it on Management \u2192 Status \u2192 Waiting for Google Admin. no: writes go straight to Google Admin. The sample is yes on the real copy and no on a test copy.' },
    { key: 'liveFrom', label: 'First live run of Google Admin writes', kind: 'date', sample: '', blankOk: true, later: true,
      meaning: 'The day writes to Google Admin first went live, such as 2027-01-04. Approval is needed for 7 days from it. Blank: no live run yet, so approval is needed (when the setting above says yes) until an admin approves the first waiting writes, which fills this in with that day.' },
    { key: 'alertEmails', label: 'Alert email addresses', kind: 'alertEmails', sample: '', blankOk: true, later: true,
      meaning: 'One or two district addresses, separated by commas. A failed nightly copy emails them (at most one email per copy per day), and so does the tool switching Google Admin writes off by itself. No other email is sent. Blank: no email.' },
    { key: 'flags', label: 'Student flags', kind: 'flags', sample: 'OOD', later: true, blankOk: true,
      meaning: 'The flags a technician may put on a person (on their page): names separated by commas, each up to 24 characters. OOD (out of district) is the first. A flag shows a chip, a Search and Audit filter and a one-line note, and changes no Audit check. Taking a name out of the list does not clear it from people who carry it; it only stops it being set again. Blank: no flags can be set.' }
  ],

  // The values with no rows in the District tab. The email domain is
  // FIRST_ADMIN's when that is set, so a district at another domain can sign in
  // and make its sheet.
  sample: function () {
    var o = {};
    District.FIELDS.forEach(function (f) { o[f.key] = f.sample; });
    var first = String(Settings.get('FIRST_ADMIN') || '').trim().toLowerCase().split('@')[1];
    if (first && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(first)) o.emailDomain = first;
    // Rule 71: the real copy starts with approval on; a test copy, the demo and the tests write to fakes and start with it off.
    o.needApproval = Settings.servicesMode() === 'real' ? 'yes' : 'no';
    return o;
  },

  field: function (key) { return District.FIELDS.filter(function (f) { return f.key === key; })[0]; },

  // A value as stored, or a UserError naming the setting.
  clean: function (f, v) {
    v = String(v == null ? '' : v).trim();
    if (f.kind === 'domain') {
      v = v.toLowerCase().replace(/^@/, '');
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v)) throw Debug.userError(f.label + ' is a domain such as example.org.');
      return v;
    }
    if (f.kind === 'words') {
      var words = [];
      v.split(/[,;\n]/).forEach(function (w) { w = w.trim(); if (w && words.map(function (x) { return x.toLowerCase(); }).indexOf(w.toLowerCase()) < 0) words.push(w); });
      if (!words.length || words.some(function (w) { return w.length > 40 || /[\/\u0000-\u001f]/.test(w); })) {
        throw Debug.userError(f.label + ' are one or more words, separated by commas, such as Faculty, Staff: each up to 40 characters, with no slash.');
      }
      return words.join(', ');
    }
    if (f.kind === 'flags') { // T85, rule 94: short names, no comma, no two alike
      var names = [];
      v.split(/[,;\n]/).forEach(function (w) { w = w.replace(/\s+/g, ' ').trim(); if (w && names.map(function (x) { return x.toLowerCase(); }).indexOf(w.toLowerCase()) < 0) names.push(w); });
      if (!names.length && f.blankOk) return '';
      if (names.length > 12 || names.some(function (w) { return w.length > 24 || /[\u0000-\u001f|:]/.test(w); })) {
        throw Debug.userError(f.label + ' are up to 12 names separated by commas, each up to 24 characters with no colon or bar, or blank for none.');
      }
      return names.join(', ');
    }
    if (f.kind === 'folderId') {
      var url = /\/folders\/([A-Za-z0-9_-]+)/.exec(v);
      if (url) v = url[1];
      if (!v && f.blankOk) return '';
      if (!/^[A-Za-z0-9_-]{6,100}$/.test(v)) throw Debug.userError(f.label + ' is a Drive folder ID (6 or more letters, digits, dashes or underscores) or the address of the folder, or blank.');
      return v;
    }
    if (f.kind === 'emails') {
      var list = [];
      v.toLowerCase().split(/[,;\s]+/).forEach(function (e) { if (e && list.indexOf(e) < 0) list.push(e); });
      if (list.length > 30 || list.some(function (e) { return !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || e.length > 120; })) {
        throw Debug.userError(f.label + ' are email addresses separated by commas (at most 30), or blank.');
      }
      return list.join(', ');
    }
    if (f.kind === 'text') {
      if (!v && f.blankOk) return '';
      if (!v || v.length > 80 || /[\u0000-\u001f]/.test(v)) throw Debug.userError(f.label + ' is up to 80 characters of text' + (f.blankOk ? ', or blank for none' : '') + '. <class year> becomes a class\u2019s year.');
      return v;
    }
    if (f.kind === 'count') {
      var n = /^\d{1,5}$/.test(v) ? Number(v) : 0;
      if (n < f.min || n > f.max) throw Debug.userError(f.label + ' is a whole number from ' + f.min + ' to ' + f.max + '.');
      return String(n);
    }
    if (f.kind === 'yesno') {
      var yn = v.toLowerCase();
      if (/^(yes|y|true|on)$/.test(yn)) return 'yes';
      if (/^(no|n|false|off)$/.test(yn)) return 'no';
      throw Debug.userError(f.label + ' is yes or no.');
    }
    if (f.kind === 'date') {
      if (!v && f.blankOk) return '';
      var dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      var when = dm ? new Date(Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]))) : null;
      if (!when || when.toISOString().slice(0, 10) !== v) throw Debug.userError(f.label + ' is a day such as 2027-01-04' + (f.blankOk ? ', or blank' : '') + '.');
      return v;
    }
    if (f.kind === 'alertEmails') {
      if (!v && f.blankOk) return '';
      var list = [];
      v.toLowerCase().split(/[\s,;]+/).forEach(function (a) { if (a && list.indexOf(a) < 0) list.push(a); });
      if (!list.length || list.length > 2 || list.some(function (a) { return !/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(a) || a.length > 80; })) {
        throw Debug.userError(f.label + ' are one or two email addresses, separated by a comma' + (f.blankOk ? ', or blank for no email' : '') + '.');
      }
      return list.join(', ');
    }
    if (f.kind === 'monthday') {
      var md = /^(\d{1,2})\s*[-\/]\s*(\d{1,2})$/.exec(v);
      var mo = md ? Number(md[1]) : 0, dy = md ? Number(md[2]) : 0;
      var last = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
      if (!md || mo < 1 || mo > 12 || dy < 1 || dy > last) throw Debug.userError(f.label + ' is a month and day such as 06-20.');
      return (mo < 10 ? '0' : '') + mo + '-' + (dy < 10 ? '0' : '') + dy;
    }
    var m = /^(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?$/.exec(v);
    var lo = m ? Number(m[1]) : 0, hi = m ? Number(m[2] || m[1]) : 0;
    if (!m || lo < 1 || hi > 20 || lo > hi) throw Debug.userError(f.label + ' is a number of digits from 1 to 20, or a range such as 6-7.');
    return lo === hi ? String(lo) : lo + '-' + hi;
  },

  // Does an ID have the right number of digits for its kind ('studentDigits' or
  // 'staffDigits')? values: the values to judge by (default: this execution's).
  fits: function (key, id, values) {
    var s = String(id == null ? '' : id).trim();
    if (!/^\d+$/.test(s)) return false;
    var p = String((values || District.get().values)[key]).split('-');
    return s.length >= Number(p[0]) && s.length <= Number(p[1] || p[0]);
  },

  cache: function () {
    try { return typeof CacheService !== 'undefined' ? CacheService.getScriptCache() : null; } catch (e) { return null; }
  },

  // { values, source: 'tab' | 'sample', problems: [...] }
  // 'tab' once the District tab has rows; before that, the sample values. A tab that cannot be read fails the call (see above).
  get: function () {
    if (DISTRICT_NOW_) return DISTRICT_NOW_;
    var cache = District.cache();
    var hit = null;
    try { hit = cache && cache.get(DISTRICT_CACHE_KEY_); } catch (e) { hit = null; } // a cache that errors is no reason to stop: the tab is read instead
    if (hit) {
      try { return (DISTRICT_NOW_ = JSON.parse(hit)); } catch (e) { /* read it again */ }
    }
    var out = Store.readSettings('District settings', 'District.get', District.readTab_);
    if (cache && out.source === 'tab') { try { cache.put(DISTRICT_CACHE_KEY_, JSON.stringify(out), 600); } catch (e) { /* the next execution reads the tab */ } } // never a sample: the tab may be filled in a minute
    return (DISTRICT_NOW_ = out);
  },

  // One read of the tab: { values, source, problems }. Throws what the Sheet throws.
  readTab_: function () {
    var out = { values: District.sample(), source: 'sample', problems: [] };
    var tab = Store.book().getSheetByName(DISTRICT_TAB_);
    // By the names in the tab's own header (Setting, Value, Meaning), as Schools is read: a tab whose columns are in another
    // order or have a column of someone's own still reads right, and the page names what is off.
    var found = tab ? Schema.byHeader('District', tab.getDataRange().getValues()) : null;
    var rows = found ? found.rows : [];
    var lacks = found ? found.missing.filter(function (h) { return h === 'Setting' || h === 'Value'; }) : [];
    if (lacks.length) {
      out.problems.push('The District tab has no ' + lacks.join(', ') + ' column, so the sample values are used. Put the header back as the tool made it (Setting, Value, Meaning) or run setupSheet().');
    } else if (rows.some(function (r) { return r.setting.trim(); })) {
      var problem = Schema.headerProblem('District', found);
      if (problem) out.problems.push(problem);
      out.source = 'tab';
      var byLabel = {};
      rows.forEach(function (r) { byLabel[r.setting.trim()] = r.value; });
      District.FIELDS.forEach(function (f) {
        var v = byLabel[f.label];
        if (v === undefined && f.later) return; // a setting added after this tab was made: the sample value until the next save
        if (v !== undefined && String(v).trim() === '' && f.blankOk) { out.values[f.key] = ''; return; } // blank is a choice here
        if (v === undefined || String(v).trim() === '') {
          out.problems.push(f.label + ' is empty in the District tab, so the sample value is used.');
          return;
        }
        try { out.values[f.key] = District.clean(f, v); } catch (e) {
          out.problems.push(e.message + ' The tab says something else, so the sample value is used.');
        }
      });
    }
    return out;
  },

  // At the start of every execution: read the values afresh and apply them.
  begin: function () {
    DISTRICT_NOW_ = null;
    Core.setDomain(District.get().values.emailDomain);
  },

  forget: function () {
    DISTRICT_NOW_ = null;
    var c = District.cache();
    if (c) c.remove(DISTRICT_CACHE_KEY_);
  },

  // People in the record whose ID has the wrong length, by kind, under values.
  idCounts: function (values) {
    var out = { student: { wrong: 0, total: 0 }, staff: { wrong: 0, total: 0 } };
    Store.read('People').forEach(function (p) {
      var k = p.role === 'student' ? 'student' : p.role === 'staff' ? 'staff' : '';
      if (!k || !p.secondId || p.suspended === 'yes' || Core.isManual(p)) return; // a manual user's number is typed by hand (rule 96)
      out[k].total++;
      if (!District.fits(k + 'Digits', p.secondId, values)) out[k].wrong++;
    });
    return out;
  },

  // What Management → District shows.
  state: function () {
    var d = District.get(), sample = District.sample();
    return {
      source: d.source, problems: d.problems, tab: DISTRICT_TAB_, ids: District.idCounts(d.values),
      fields: District.FIELDS.map(function (f) {
        return { key: f.key, label: f.label, kind: f.kind, meaning: f.meaning, sample: sample[f.key], value: d.values[f.key] };
      })
    };
  },

  // The values a save would leave, refused whole on nonsense. Fields left out keep their values.
  proposed: function (tech, changes) {
    var cur = District.get().values, next = Object.assign({}, cur);
    District.FIELDS.forEach(function (f) {
      if (changes && changes[f.key] !== undefined && changes[f.key] !== null) next[f.key] = District.clean(f, changes[f.key]);
    });
    if (next.emailDomain !== cur.emailDomain && String(tech.email).split('@')[1] !== next.emailDomain) {
      throw Debug.userError('Your own address is not at ' + next.emailDomain + ', so saving it would lock you out. An admin at that domain has to change it.');
    }
    // Alerts go to district addresses only (rule 72).
    if (next.alertEmails && next.alertEmails.split(', ').some(function (a) { return a.split('@')[1] !== next.emailDomain; })) {
      throw Debug.userError('Alert email addresses must be at ' + next.emailDomain + ': alerts go to district addresses only.');
    }
    // A full export names students and staff, so it is never shared outside the district: viewers are district addresses only (review 2, M2).
    // Only when this save touches the viewers or the domain: a value left in the tab by hand does not stop an unrelated save (Exports.viewers leaves it out).
    var touches = function (k) { return changes && changes[k] !== undefined && changes[k] !== null; };
    if ((touches('exportViewers') || touches('emailDomain')) && next.exportViewers && next.exportViewers.split(', ').some(function (a) { return a.split('@')[1] !== next.emailDomain; })) {
      throw Debug.userError('Who may open named exports must be addresses at ' + next.emailDomain + ': a full export names students and staff, so it is never shared outside the district.');
    }
    // Full files and AI-safe files must not share a folder: the AI-safe folder is the one every technician and AI tool reads (review 2, m1).
    if ((touches('exportsFolder') || touches('aiExportsFolder')) && next.exportsFolder && next.exportsFolder === next.aiExportsFolder) {
      throw Debug.userError('The Exports folder and the AI-safe exports folder must be two different folders: the AI-safe one is read by every technician and by AI tools, and the other holds files with names.');
    }
    return next;
  },

  changes: function (a, b) {
    return District.FIELDS.filter(function (f) { return a[f.key] !== b[f.key]; })
      .map(function (f) { return { key: f.key, label: f.label, old: a[f.key], 'new': b[f.key] }; });
  },

  // Writes the values to the District tab, one row per setting (the caller holds
  // the lock). The tab is made by setupSheet; ensureStructure again if it is not there.
  writeTab: function (values) {
    var book = Store.book();
    var tab = book.getSheetByName(DISTRICT_TAB_);
    if (!tab) { Store.ensureStructure(); tab = book.getSheetByName(DISTRICT_TAB_); }
    Store.widen_(tab, 'District'); // the rows go in by position, so the header must be the tool's (a short one gets its missing cells)
    var rows = District.FIELDS.map(function (f) { return [f.label, values[f.key], f.meaning]; });
    tab.getRange(2, 1, rows.length, 3).setNumberFormat('@').setValues(rows); // text, so 6-7 never turns into a date
  },

  // The exports folders a save would leave may not be, hold or sit inside the folder of the master record, nor each other (Exports.checkRelations_).
  checkFolders_: function (tech, changes) {
    var touches = function (k) { return changes && changes[k] !== undefined && changes[k] !== null; };
    if (!touches('exportsFolder') && !touches('aiExportsFolder')) return;
    var next = District.proposed(tech, changes);
    Exports.checkSettings_(next.exportsFolder, next.aiExportsFolder);
  },

  // T14: what saving would change, before it is saved.
  preview: function (tech, changes) {
    District.checkFolders_(tech, changes);
    var d = District.get(), next = District.proposed(tech, changes);
    return { changes: District.changes(d.values, next), before: District.idCounts(d.values), after: District.idCounts(next), creates: d.source !== 'tab', tab: DISTRICT_TAB_ };
  },

  // Writes the values to the District tab, one Log transaction, one line per
  // changed value (and one the first time, when the tab has no rows yet).
  // The settings it starts from are read inside the lock, as the tab holds them now: not this execution's earlier read, which may be
  // ten minutes old or older than another admin's save. A tab that cannot be read fails the save (Store.readSettings): it never
  // writes sample values over settings it could not see.
  save: function (tech, changes) {
    District.checkFolders_(tech, changes); // Drive reads, so before the lock
    var saved = Store.withLock(function () {
      District.forget();
      var d = District.get(), next = District.proposed(tech, changes);
      var ch = District.changes(d.values, next);
      if (!ch.length && d.source === 'tab') return false;
      var tx = Store.tx(tech.email, 'District settings');
      if (d.source !== 'tab') tx.log({ system: 'Setting', field: 'district setting', old: '', 'new': 'Filled in the District tab of the master record' });
      ch.forEach(function (c) { tx.log({ system: 'Setting', field: 'district setting', old: c.label + ': ' + c.old, 'new': c.label + ': ' + c['new'] }); });
      District.writeTab(next); Store.commit(tx);
      return true;
    });
    if (saved) District.forget();
    District.begin();
    return District.state();
  }
};
