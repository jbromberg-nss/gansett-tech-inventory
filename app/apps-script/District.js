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
// Each execution reads the values once (District.begin() in serve_ and doGet),
// through a 10-minute script cache.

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
      meaning: 'How many digits a staff ID has: one number, or a range such as 4-5. Audit lists IIQ staff IDs of another length.' }
  ],

  // The values with no rows in the District tab. The email domain is
  // FIRST_ADMIN's when that is set, so a district at another domain can sign in
  // and make its sheet.
  sample: function () {
    var o = {};
    District.FIELDS.forEach(function (f) { o[f.key] = f.sample; });
    var first = String(Settings.get('FIRST_ADMIN') || '').trim().toLowerCase().split('@')[1];
    if (first && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(first)) o.emailDomain = first;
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
  // 'tab' once the District tab has rows; before that, the sample values.
  get: function () {
    if (DISTRICT_NOW_) return DISTRICT_NOW_;
    var cache = District.cache();
    var hit = cache && cache.get(DISTRICT_CACHE_KEY_);
    if (hit) {
      try { return (DISTRICT_NOW_ = JSON.parse(hit)); } catch (e) { /* read it again */ }
    }
    var out = { values: District.sample(), source: 'sample', problems: [] };
    try {
      var tab = Store.book().getSheetByName(DISTRICT_TAB_);
      var rows = tab ? tab.getDataRange().getValues().slice(1) : [];
      if (rows.some(function (r) { return String(r[0]).trim(); })) {
        out.source = 'tab';
        var byLabel = {};
        rows.forEach(function (r) { byLabel[String(r[0]).trim()] = r[1]; });
        District.FIELDS.forEach(function (f) {
          var v = byLabel[f.label];
          if (v === undefined || String(v).trim() === '') {
            out.problems.push(f.label + ' is empty in the District tab, so the sample value is used.');
            return;
          }
          try { out.values[f.key] = District.clean(f, v); } catch (e) {
            out.problems.push(e.message + ' The tab says something else, so the sample value is used.');
          }
        });
      }
    } catch (e) {
      out.problems.push('The District tab could not be read, so the sample values are used.');
      Debug.write('warn', 'District.get', 'read failed: ' + (e && e.name));
    }
    if (cache) cache.put(DISTRICT_CACHE_KEY_, JSON.stringify(out), 600);
    return (DISTRICT_NOW_ = out);
  },

  // At the start of every execution: read the values afresh and apply them.
  begin: function () {
    DISTRICT_NOW_ = null;
    try { Core.setDomain(District.get().values.emailDomain); } catch (e) { Core.setDomain(District.sample().emailDomain); }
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
      if (!k || !p.secondId || p.suspended === 'yes') return;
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
    var rows = District.FIELDS.map(function (f) { return [f.label, values[f.key], f.meaning]; });
    tab.getRange(2, 1, rows.length, 3).setNumberFormat('@').setValues(rows); // text, so 6-7 never turns into a date
  },

  // T14: what saving would change, before it is saved.
  preview: function (tech, changes) {
    var d = District.get(), next = District.proposed(tech, changes);
    return { changes: District.changes(d.values, next), before: District.idCounts(d.values), after: District.idCounts(next), creates: d.source !== 'tab', tab: DISTRICT_TAB_ };
  },

  // Writes the values to the District tab, one Log transaction, one line per
  // changed value (and one the first time, when the tab has no rows yet).
  save: function (tech, changes) {
    var d = District.get(), next = District.proposed(tech, changes);
    var ch = District.changes(d.values, next);
    if (!ch.length && d.source === 'tab') return District.state();
    var tx = Store.tx(tech.email, 'District settings');
    if (d.source !== 'tab') tx.log({ system: 'Setting', field: 'district setting', old: '', 'new': 'Filled in the District tab of the master record' });
    ch.forEach(function (c) { tx.log({ system: 'Setting', field: 'district setting', old: c.label + ': ' + c.old, 'new': c.label + ': ' + c['new'] }); });
    Store.withLock(function () { District.writeTab(next); Store.commit(tx); });
    District.forget();
    District.begin();
    return District.state();
  }
};
