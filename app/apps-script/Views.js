// Views: what the page reads. Search list, device and user pages, the Meraki
// lookup, the Log, exports (full and AI-safe), hash lookup, the AI-safe
// problem report and Management -> Status. Nothing here writes the record.

var Views = {
  testConnections: function () {
    var tries = [
      ['Google Admin devices', function () { return Services.gadmin().listDevices({ maxResults: 1 }).chromeosdevices.length; }],
      ['Google Admin users', function () { return Services.gadmin().listUsers({ maxResults: 1 }).users.length; }],
      ['PDQ', function () { return Services.pdq().listDevices({ maxResults: 1 }).data.length; }],
      ['Meraki', function () { var r = Services.meraki().searchClient('02:00:00:00:00:00'); return r ? 1 : 0; }],
      ['IIQ users', function () { return Services.iiqUsers().listUsers({ maxResults: 1 }).users.length; }],
      ['Dell warranty', function () { return Services.dell().getWarranties(['TESTCONN1']).length; }]
    ];
    return { mode: Settings.servicesMode(), results: tries.map(function (t) {
      try { t[1](); return { system: t[0], ok: true, text: 'Answered.' }; }
      catch (e) { return { system: t[0], ok: false, text: Core.scrub(e && e.message) }; }
    }) };
  },

  LAPTOP_ROLES: ['assigned', 'spare', 'library loaner', 'repair loaner', 'sub loaner', 'staff loaner'],

  // Every device at a school ('' = all schools), compact, for the live filter
  // and the pickers, plus the user list (T09 rounds 4, 11-13, 22).
  searchList: function (school) {
    school = String(school || '');
    var devices = Store.read('Devices');
    var people = Store.read('People');
    var g = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    var w = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    var byEmail = Views.byKey(people, 'email');
    var find = Views.finder(byEmail);
    var rows = devices.filter(function (d) { return !school || d.school === school; }).map(function (d) {
      return Views.listRow(d, find(d.person), g[d.serial], w[d.serial]);
    });
    // Deleted devices (T47): a group of their own in Search, below the devices in inventory.
    var gone = Store.read('Deleted_Devices').filter(function (a) { return !school || a.school === school; }).map(function (a) {
      return { serial: a.serial, school: a.school, role: a.role, number: a.number, model: Views.deletedModel(a), room: a.room,
        person: a.person, name: Views.displayName(find(a.person)),
        deleted: a.deleted, reason: a.reason, deletedBy: a.deletedBy || '' };
    });
    gone.sort(function (x, y) { return String(y.deleted).localeCompare(String(x.deleted)); });
    return {
      school: school,
      devices: rows,
      deleted: gone,
      people: people.map(function (p) {
        return { email: p.email, name: (p.firstName + ' ' + p.lastName).trim(), role: p.role, grade: p.grade,
          school: p.school, secondId: p.secondId, suspended: p.suspended === 'yes', transition: p.transition === 'yes' };
      }),
      copies: Copies.NAMES.map(Copies.status).map(function (s) { return { name: s.name, lastGood: s.lastGood, stale: s.stale }; })
    };
  },

  // The record has a model only for devices no system reports; for the rest it is in the text saved at deletion.
  deletedModel: function (a) {
    if (a.model) return a.model;
    var m = /(?:^|; )model ([^;|]+?)\s*(?:;|\||$)/.exec(a.lastKnown || '');
    return m ? m[1] : '';
  },

  listRow: function (d, p, g, w) {
    var kind = g ? 'ChromeOS' : w ? 'Windows' : d.role === 'equipment' ? 'Equipment' : 'Other';
    return {
      serial: d.serial, school: d.school, role: d.role, number: d.number, room: d.room, updated: d.updated,
      warrantyEnd: d.warrantyEnd, notes: String(d.notes || '').slice(0, 120), inRepair: !!d.repair, lent: !!d.lent,
      person: d.person, name: Views.displayName(p), grade: p ? p.grade : '',
      personRole: p ? p.role : '', personSchool: p ? p.school : '', secondId: p ? p.secondId || '' : '',
      kind: kind, model: (g && g.model) || (w && w.model) || d.model || '',
      ou: g ? g.orgUnit : '', status: g ? g.status : '', hostname: w ? w.hostname : '',
      lastActive: g ? g.lastActive : w ? String(w.lastSeen).slice(0, 10) : '',
      lastActiveFrom: g ? 'GAdmin' : w ? 'PDQ' : '', latestUser: g ? g.latestUser : w ? w.lastUser : '',
      autoUpdate: g ? g.autoUpdate : '', wifiMac: g ? g.wifiMac : w ? w.mac : ''
    };
  },

  byKey: function (rows, key) {
    var o = {};
    rows.forEach(function (r) { o[r[key]] = r; });
    return o;
  },

  // --- names (T48) -----------------------------------------------------------------------
  // Everywhere an email becomes a person's name goes through finder(): People first, then
  // Former_People (a person who left the user list). A copy set up before Former_People existed
  // simply has no former people yet.
  formerRows: function () {
    try { return Store.read('Former_People'); } catch (e) { return []; }
  },
  // email -> a plain {firstName, lastName, role, school, grade} for the names in a history line.
  formerMap: function () {
    var o = {};
    Views.formerRows().forEach(function (f) { o[f.email] = { email: f.email, firstName: f.firstName, lastName: f.lastName, role: f.role, school: f.school, grade: f.grade, removed: f.removed, former: true }; });
    return o;
  },
  // find(email) -> the People row, else the Former_People row marked { former: true }, else null.
  // peopleByEmail: People by email, which most callers already hold. Former_People is read once, when first needed.
  finder: function (peopleByEmail) {
    var former = null;
    return function (email) {
      if (!email) return null;
      var p = peopleByEmail[email];
      if (p) return p;
      if (former === null) former = Views.formerMap();
      return former[email] || null;
    };
  },
  plainName: function (p) { return p ? (String(p.firstName || '') + ' ' + String(p.lastName || '')).trim() : ''; },
  // "Max Chilton", or "Max Chilton (former)" for someone who has left the user list. '' when unknown.
  displayName: function (p) { return p ? Views.plainName(p) + (p.former ? ' (former)' : '') : ''; },
  namer: function (peopleByEmail) {
    var find = Views.finder(peopleByEmail);
    return function (email) { return Views.displayName(find(email)); };
  },

  // One device: the record (or its Deleted_Devices row), what the tool would write to
  // GAdmin, the nightly copies, GAdmin or PDQ right now, and its Log.
  devicePage: function (serial) {
    serial = Actions.serial(serial);
    var d = Store.read('Devices').filter(function (x) { return x.serial === serial; })[0];
    var deleted = null;
    if (!d) {
      var a = Store.read('Deleted_Devices').filter(function (x) { return x.serial === serial; });
      deleted = a[a.length - 1] || null;
      if (!deleted) throw Debug.userError('No device with serial ' + serial + '.');
    }
    var rec = d || deleted;
    var peopleRows = Store.read('People');
    var byEmail = Views.byKey(peopleRows, 'email');
    var nameFor = Views.namer(byEmail);
    var person = Actions.person(byEmail[rec.person]);
    var g = Store.read('GAdmin_Copy').filter(function (x) { return x.serial === serial; })[0] || null;
    var w = Store.read('PDQ_Copy').filter(function (x) { return x.serial === serial; })[0] || null;
    var devices = Store.read('Devices');
    var view = {
      serial: serial, inInventory: !!d,
      deleted: deleted ? { deleted: deleted.deleted, reason: deleted.reason, txId: deleted.txId, deletedBy: deleted.deletedBy || '', lastKnown: deleted.lastKnown || '' } : null,
      record: Views.clean(rec), person: person,
      expected: Plan.gadminTarget(rec, person),
      gadminCopy: g ? Views.clean(g) : null, pdqCopy: w ? Views.clean(w) : null,
      live: Views.live(serial),
      waiting: Store.read('Waiting').some(function (x) { return x.serial === serial; }),
      roomRequired: Core.roomWhy(rec, w),
      nextNumber: Plan.numbered(rec.role) ? Plan.nextFreeNumber(rec.role, rec.school, devices) : '',
      batchWarranty: d && !rec.warrantyEnd ? Import.batchDate(serial, rec.model, devices) : null,
      log: Views.logFor({ serial: serial }),
      today: Views.today(),
      usage: Views.usage(function (u) { return u.serial === serial; }),
      names: {}
    };
    if (view.live && view.live.latestUser && nameFor(view.live.latestUser)) view.names[view.live.latestUser] = nameFor(view.live.latestUser);
    // The Usage card and the Log's Use tab name the people who used it; the GAdmin card its recent users.
    Views.addNames(view.names, view.usage.map(function (u) { return { person: u.user }; })
      .concat(((view.live && view.live.recentUsers) || []).map(function (e) { return { person: e }; })), nameFor);
    if (deleted && !deleted.deletedBy) { // a row from before Deleted_By: the Log knows who
      var by = view.log.filter(function (l) { return l.txId === deleted.txId; })[0];
      view.deleted.deletedBy = by ? by.tech : '';
    }
    // The owner too, so a former owner shows by name ("Jane Doe (former)") and not by email.
    Views.addNames(view.names, view.log.concat([{ person: rec.person }], view.deleted ? [{ tech: view.deleted.deletedBy }] : []), nameFor);
    return view;
  },

  // The page's today (the fakes' today in a test copy), as YYYY-MM-DD.
  today: function () { return now_().toISOString().slice(0, 10); },

  // USAGE_DAYS of the Usage tab (one row per active day: the device's latest user that day, and minutes),
  // oldest first, for the rows keep(row) says. The page draws the 30-day strip and the Use lists from it.
  USAGE_DAYS: 30,
  usage: function (keep) {
    var from = new Date(Date.parse(Views.today()) - (Views.USAGE_DAYS - 1) * 86400000).toISOString().slice(0, 10);
    return Store.read('Usage').filter(function (u) { return u.date >= from && keep(u); })
      .map(function (u) { return { serial: u.serial, date: String(u.date), user: u.user, minutes: Number(u.minutes) || 0 }; })
      .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  },

  clean: function (row) {
    var o = {};
    Object.keys(row).forEach(function (k) { if (k !== '_row') o[k] = row[k]; });
    return o;
  },

  // GAdmin or PDQ as they are right now.
  live: function (serial) {
    try {
      var g = Services.gadmin().getDevice(serial);
      if (g) {
        return { system: 'GAdmin', model: g.model, ou: g.orgUnitPath, status: g.status, lastSync: g.lastSync || '',
          annotatedUser: g.annotatedUser || '', annotatedLocation: g.annotatedLocation || '',
          assetId: g.annotatedAssetId || '', notes: g.notes || '', autoUpdate: String(g.autoUpdateThrough || '').slice(0, 10),
          latestUser: (g.recentUsers && g.recentUsers[0] && g.recentUsers[0].email) || '',
          recentUsers: (g.recentUsers || []).slice(0, 4).map(function (u) { return String(u.email || '').toLowerCase(); }).filter(String) };
      }
      var w = Services.pdq().getDevice(serial);
      if (w) return { system: 'PDQ', model: w.model, hostname: w.name, lastSeen: w.lastSeenAt || '', latestUser: String(w.lastUser || '').replace(/^.*\\/, '').toLowerCase() };
      return { system: 'none' };
    } catch (e) {
      Debug.write('warn', 'live', 'live read failed for ' + serial + ': ' + (e && e.message));
      return { system: 'error' };
    }
  },

  // The Meraki lookup (T03): GAdmin Wi-Fi MAC, then Ethernet MAC (PDQ's MAC
  // for Windows); the newest lastSeen wins. Asked live, never stored.
  DISAGREE_DAYS: 3,

  network: function (serial) {
    serial = Actions.serial(serial);
    var g = Store.read('GAdmin_Copy').filter(function (x) { return x.serial === serial; })[0];
    var w = Store.read('PDQ_Copy').filter(function (x) { return x.serial === serial; })[0];
    var rec = Store.read('Devices').filter(function (x) { return x.serial === serial; })[0];
    var macs = [g && g.wifiMac, g && g.ethernetMac, w && w.mac, rec && rec.mac].filter(function (m, i, a) { return m && a.indexOf(m) === i; });
    var best = null;
    var failed = false;
    macs.forEach(function (mac) {
      try {
        var c = Services.meraki().searchClient(mac);
        ((c && c.records) || []).forEach(function (r) {
          if (!best || Number(r.lastSeen) > Number(best.lastSeen)) best = r;
        });
      } catch (e) {
        failed = true;
        Debug.write('warn', 'network', 'Meraki lookup failed for ' + serial + ': ' + (e && e.message));
      }
    });
    var out = {
      serial: serial, asked: macs.length, failed: failed, seen: !!best,
      gadminIp: g ? g.lastIp : '', gadminIpWhen: g ? g.lastSync : '', wifiMac: g ? g.wifiMac : w ? w.mac : '',
      ethernetMac: g ? g.ethernetMac : ''
    };
    if (best) {
      out.lastSeen = new Date(Number(best.lastSeen) * 1000).toISOString();
      out.ap = best.recentDeviceName || '';
      out.ip = best.ip || '';
      out.ssid = best.ssid || '';
      out.switchport = best.switchport || '';
      out.network = best.network ? best.network.name : '';
    }
    // T32 default: the newest sighting leads, and the card names its source.
    // Same day: Meraki first (it has the access point), then the device's own report.
    var seenBy = [];
    if (best) seenBy.push({ source: 'Meraki', when: out.lastSeen, where: (out.ap || out.network) + (out.ip ? ', IP ' + out.ip : ''), rank: 0 });
    if (g && g.lastSync) seenBy.push({ source: 'Google Admin', when: g.lastSync, where: g.lastIp ? 'IP ' + g.lastIp : '', rank: 1 });
    if (w && w.lastSeen) seenBy.push({ source: 'PDQ', when: w.lastSeen, where: w.hostname, rank: 1 });
    seenBy.sort(function (a, b) {
      var da = String(a.when).slice(0, 10), db = String(b.when).slice(0, 10);
      return da !== db ? (da < db ? 1 : -1) : a.rank - b.rank;
    });
    out.seenBy = seenBy.map(function (s) { return { source: s.source, when: s.when, where: s.where }; });
    // T32 default conflict rule: sources more than 3 days apart are both shown (as now) and called out.
    if (seenBy.length > 1) {
      var gap = Math.round((Date.parse(String(seenBy[0].when).slice(0, 10)) - Date.parse(String(seenBy[seenBy.length - 1].when).slice(0, 10))) / 86400000);
      if (gap > Views.DISAGREE_DAYS) out.disagree = seenBy[0].source + ' saw it ' + gap + ' days after ' + seenBy[seenBy.length - 1].source + ' did: the older one may be stale.';
    }
    // T25 default: a MAC Meraki never saw, on a device that reports to Google, is called out, not guessed at.
    if (!best && macs.length && g && g.lastSync) {
      out.macHint = 'Meraki has never seen this device\'s MAC, though it reported to Google Admin on ' + String(g.lastSync).slice(0, 10) +
        '. It may be showing Meraki a different MAC (private Wi-Fi address, a dock, a replaced Wi-Fi card).';
    }
    out.merakiOnly = !g && !w && !!(rec && rec.mac);
    var netSchool = String(out.network || '').toUpperCase();
    if (rec && Core.SCHOOLS.indexOf(netSchool) >= 0 && netSchool !== rec.school) {
      out.otherSchool = 'Meraki last saw it on the ' + netSchool + ' network; the record has it at ' + rec.school + '.';
    }
    return out;
  },

  // A user: who they are, their devices, their Google account now, and their Log.
  personPage: function (email) {
    email = Actions.email(email);
    var peopleRows = Store.read('People');
    var byEmail = Views.byKey(peopleRows, 'email');
    var p = byEmail[email];
    if (!p) throw Debug.userError('No user with that email in the user list.');
    var person = Actions.person(p);
    var g = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    var w = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    var devices = Store.read('Devices').filter(function (d) { return d.person === email; })
      .map(function (d) { return Views.listRow(d, p, g[d.serial], w[d.serial]); });
    var signedIn = Object.keys(g).filter(function (s) { return g[s].latestUser === email; });
    var google = null;
    try {
      var u = Services.gadmin().getUser(email);
      if (u) google = { orgUnit: u.orgUnitPath, lastLogin: u.lastLoginTime || '', created: u.creationTime || '', suspended: !!u.suspended };
    } catch (e) {
      Debug.write('warn', 'personPage', 'GAdmin user read failed for ' + Debug.token(email) + ': ' + (e && e.message));
      google = { error: true };
    }
    var view = {
      person: person, gradeSource: p.gradeSource, schoolSource: p.schoolSource, refreshed: p.refreshed,
      expectedOu: devices.length ? Core.ouFor({ role: 'assigned', school: devices[0].school }, person) : Core.ouFor({ role: 'assigned', school: person.school }, person),
      devices: devices, latestUserOn: signedIn, google: google,
      log: Views.logFor({ person: email }),
      today: Views.today(), use: Views.personUse(email, byEmail),
      deviceUse: Views.usage(function (u) { return devices.some(function (d) { return d.serial === u.serial; }); }),
      names: {}
    };
    Views.addNames(view.names, view.log.concat(view.use.map(function (u) { return { person: u.person }; }),
      view.deviceUse.map(function (u) { return { person: u.user }; })), Views.namer(byEmail));
    return view;
  },

  // The person page's Use tab: each device they were the latest user of on an active day in the last
  // USAGE_DAYS, with the days, minutes, last day, and enough of the device to group and colour it.
  personUse: function (email, byEmail) {
    var by = {};
    Views.usage(function (u) { return u.user === email; }).forEach(function (u) {
      var o = by[u.serial] || (by[u.serial] = { serial: u.serial, days: 0, minutes: 0, last: '', days30: [] });
      o.days++; o.minutes += u.minutes; o.last = u.date; o.days30.push(u.date);
    });
    var devs = Views.byKey(Store.read('Devices'), 'serial');
    return Object.keys(by).map(function (s) {
      var o = by[s], d = devs[s];
      o.role = d ? d.role : ''; o.person = d ? d.person : ''; o.school = d ? d.school : ''; o.number = d ? d.number : ''; o.model = d ? d.model : '';
      return o;
    }).sort(function (a, b) { return a.last < b.last ? 1 : a.last > b.last ? -1 : 0; });
  },

  // The newest entries, newest first (300 unless limit says otherwise): those of one device
  // ({ serial }), one person ({ person }), or any (null). Only those rows are read (T45).
  logFor: function (match, limit) {
    var n = limit || 300;
    var rows;
    if (!match) rows = Store.readLogTail(n);
    else {
      var key = match.serial !== undefined ? 'serial' : 'person';
      var hits = Store.findLogRows([key], function (o) { return o[key] === match[key]; });
      rows = Store.readLogRows(hits.slice(-n));
    }
    return rows.reverse().map(Views.clean);
  },

  // names: email -> name for the people and technicians the rows mention. nameFor: Views.namer(...).
  addNames: function (names, rows, nameFor) {
    rows.forEach(function (r) {
      [r.tech, r.person].forEach(function (e) {
        var n = e && !names[e] && nameFor(e);
        if (n) names[e] = n;
      });
    });
    return names;
  },

  // The Log tab: newest first, with names for the emails in it. Every school year
  // stays in the one tab (a laptop's or a person's history is why it is kept), so the
  // search runs here over all of it, not on the newest few thousand rows in the page (T45).
  // query: words that must all appear in the technician, user, serial, action or an old or
  // new value (a name finds the person's or technician's email too). Returns the newest
  // `limit` matches, and how many matched in all.
  logList: function (limit, query) {
    var n = Math.max(1, Math.min(Number(limit) || 2000, 10000));
    var byEmail = Views.byKey(Store.read('People'), 'email');
    var nameFor = Views.namer(byEmail);
    var words = String(query || '').toLowerCase().split(/\s+/).filter(String);
    var total = Store.logCount();
    var rows, matched = total;
    if (!words.length) rows = Views.logFor(null, n);
    else {
      var names = {};
      var nameOf = function (e) {
        if (!(e in names)) names[e] = nameFor(e);
        return names[e];
      };
      var hits = Store.findLogRows(['tech', 'action', 'serial', 'person', 'old', 'new'], function (o) {
        var hay = [o.tech, nameOf(o.tech), o.person, nameOf(o.person), o.serial, o.action, o.old, o['new']].join(' ').toLowerCase();
        return words.every(function (w) { return hay.indexOf(w) >= 0; });
      });
      matched = hits.length;
      rows = Store.readLogRows(hits.slice(-n)).reverse().map(Views.clean);
    }
    return { rows: rows, names: Views.addNames({}, rows, nameFor), total: total, matched: matched };
  },

  // --- hashes, exports and reports ----------------------------------------------

  hashKey: function () {
    var key = Settings.get('HASH_KEY');
    if (!key) { key = Utilities.getUuid() + Utilities.getUuid(); Settings.set('HASH_KEY', key); }
    return key;
  },

  // The 8-character token for a value (a name, email or number), case-blind.
  hash: function (value) {
    var v = String(value == null ? '' : value).trim().toLowerCase();
    if (!v) return '';
    return Plan.token8(Utilities.computeHmacSha256Signature(v, Views.hashKey()));
  },

  // Every value the tool knows that names a person, with its token.
  known: function () {
    var seen = {};
    var out = [];
    function add(v, kind, p) {
      v = String(v || '').trim();
      if (v.length < 3 || seen[v.toLowerCase()]) return;
      seen[v.toLowerCase()] = true;
      out.push({ value: v, token: Views.hash(v), kind: kind, email: p.email });
    }
    Store.read('People').forEach(function (p) {
      add((p.firstName + ' ' + p.lastName).trim(), 'name', p);
      add(p.email, 'email', p);
      add(p.secondId, p.role === 'student' ? 'student number' : 'staff ID', p);
    });
    // Former users too: their names and emails are still in the Log, notes and device owners (T48).
    Views.formerRows().forEach(function (p) {
      add((p.firstName + ' ' + p.lastName).trim(), 'name', p);
      add(p.email, 'email', p);
    });
    // Technicians' surnames too: the tool writes them into GAdmin notes history.
    var people = Views.byKey(Store.read('People'), 'email');
    var findTech = Views.finder(people);
    Store.read('Techs').forEach(function (t) {
      add(t.email, 'email', t);
      if (findTech(t.email)) add(findTech(t.email).lastName, 'technician surname', t);
    });
    return out;
  },

  // CSV file for the page to download. kind: 'full' or 'ai'.
  exportLog: function (tech, kind, to) {
    Views.checkFull(tech, kind);
    var find = Views.finder(Views.byKey(Store.read('People'), 'email'));
    var devices = Views.byKey(Store.read('Devices'), 'serial');
    var g = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    var w = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    var look = {
      device: function (s) {
        var d = devices[s];
        if (!d) return null;
        return { model: (g[s] && g[s].model) || (w[s] && w[s].model) || d.model, school: d.school, role: d.role, number: d.number };
      },
      // A data file names a former user plainly: a hash of "Jane Doe" has to match the known name.
      person: function (e) { return find(e); },
      techName: function (e) { return Views.plainName(find(e)); }
    };
    var table = Plan.logWide(Store.readLogAll(), look, Views.hash);
    return Views.deliver(Views.file('log', kind, table), to);
  },

  // Management -> Exports: Devices, Deleted_Devices, People, Techs or Models.
  exportTable: function (tech, name, kind, to) {
    Views.checkFull(tech, kind);
    if (name === 'Models') return Views.deliver(Views.file('models', kind, Models.table()), to);
    var PERSON_COLS = { People: ['Email', 'First_Name', 'Last_Name', 'Second_ID'], Devices: ['Person'], Deleted_Devices: ['Person', 'Deleted_By'], Techs: ['Email'],
      Former_People: ['Email', 'First_Name', 'Last_Name'] };
    if (!PERSON_COLS[name]) throw Debug.userError('No such table to export.');
    var head = Schema.tabs[name];
    var header = [];
    head.forEach(function (h) { header.push(h); if (PERSON_COLS[name].indexOf(h) >= 0) header.push(h + ' hash'); });
    var rows = Store.read(name).map(function (r) {
      var row = [];
      head.forEach(function (h) {
        var v = r[Schema.key(h)];
        row.push(v);
        if (PERSON_COLS[name].indexOf(h) >= 0) row.push(v ? Views.hash(v) : '');
      });
      return row;
    });
    return Views.deliver(Views.file(name.toLowerCase(), kind, { header: header, rows: rows }), to);
  },

  // Where an export goes. Default: the page downloads it. 'drive': a file in the
  // tech-inventory-exports folder next to the master record, which is made when
  // first used; the content stays in Drive and is not sent back to the page.
  EXPORTS_FOLDER: 'tech-inventory-exports',
  deliver: function (file, to) {
    if (to !== 'drive') return file;
    var folder = Archive.folder(Views.EXPORTS_FOLDER, true), name = file.filename, n = 1;
    while (folder.getFilesByName(name).hasNext()) name = file.filename.replace(/\.csv$/, '-' + (++n) + '.csv'); // a second export the same day keeps the first
    var made = folder.createFile(name, file.csv, 'text/csv');
    return { filename: name, rows: file.rows, saved: { folder: Views.EXPORTS_FOLDER, name: name, url: made.getUrl() } };
  },

  checkFull: function (tech, kind) {
    if (kind !== 'full' && kind !== 'ai') throw Debug.userError('Pick a full or an AI-safe export.');
    var who = Settings.get('FULL_EXPORTS') === 'technicians' ? 'technicians' : 'admins';
    if (kind === 'full' && who === 'admins' && !tech.admin) throw Debug.userError('Only admins may export full files.');
  },

  file: function (name, kind, table) {
    if (kind === 'ai') {
      table = Plan.aiSafeColumns(table);
      var scrub = Plan.scrubber(Views.known());
      table.rows = table.rows.map(function (r) { return r.map(scrub); });
    }
    var day = now_().toISOString().slice(0, 10);
    return { filename: 'gansett-' + name + '-' + (kind === 'ai' ? 'ai-safe-' : 'full-') + day + '.csv', csv: Plan.csv(table), rows: table.rows.length };
  },

  // Look up a hash (T09 round 28): what it stands for, for signed-in technicians.
  // T14 round 37: who may export full files (with names). AI-safe files stay open to every technician.
  setExports: function (tech, full) {
    var was = Settings.get('FULL_EXPORTS') === 'technicians' ? 'technicians' : 'admins';
    if (full !== 'technicians' && full !== 'admins') throw Debug.userError('Pick admins only or all technicians.');
    var now = full;
    if (was === now) return Views.exportsState();
    Settings.set('FULL_EXPORTS', now);
    var tx = Store.tx(tech.email, 'Full exports: ' + now);
    tx.log({ system: 'Setting', field: 'full exports', old: was, 'new': now });
    Store.withLock(function () { Store.commit(tx); });
    return Views.exportsState();
  },

  // T14 round 37: a new hash key. Hashes are made when a file is exported and are
  // never stored, so nothing needs rewriting; files exported before cannot be
  // looked up any more. Logged without the key; cannot be undone.
  changeHashKey: function (tech) {
    Views.hashKey();
    Settings.set('HASH_KEY', Utilities.getUuid() + Utilities.getUuid());
    Settings.set('HASH_KEY_CHANGED', now_().toISOString());
    var tx = Store.tx(tech.email, 'Change the hash key');
    tx.log({ system: 'Setting', field: 'hash key', old: '(old key)', 'new': '(new key)' });
    Store.withLock(function () { Store.commit(tx); });
    return Views.exportsState();
  },

  // Status: where the district's values come from (the District tab or the samples).
  districtStatus: function () {
    var d = District.get();
    return { source: d.source, problems: d.problems, tab: DISTRICT_TAB_ };
  },

  exportsState: function () {
    return {
      full: Settings.get('FULL_EXPORTS') === 'technicians' ? 'technicians' : 'admins', dflt: 'admins',
      // For the confirm step (T14): who gains or loses full files with the change.
      techsOnly: Store.read('Techs').filter(function (t) { return t.role !== 'admin'; }).length,
      hashKeyChanged: String(Settings.get('HASH_KEY_CHANGED') || '').slice(0, 10)
    };
  },

  lookupHash: function (token) {
    var t = String(token || '').replace(/[\[\]\s]/g, '').toUpperCase();
    if (!/^[A-Z2-9]{8}$/.test(t)) throw Debug.userError('A hash is 8 letters and digits, like [K7QF4M2A].');
    var hits = Views.known().filter(function (k) { return k.token === t; });
    var changed = Settings.get('HASH_KEY_CHANGED');
    if (!hits.length && changed) throw Debug.userError('No name, email or number the tool knows has that hash. The hash key was changed on ' + String(changed).slice(0, 10) +
      ', so hashes in files exported before then cannot be looked up.');
    var find = Views.finder(Views.byKey(Store.read('People'), 'email'));
    return hits.map(function (k) {
      var p = find(k.email);
      return { kind: k.kind, value: k.value, email: k.email, name: Views.displayName(p),
        secondId: p ? p.secondId || '' : '', school: p ? p.school : '', role: p ? p.role : 'technician' };
    });
  },

  // AI-safe problem report (T15, T37): what went wrong, with every name, email
  // and number the tool knows swapped for its hash.
  problemReport: function (tech, info) {
    info = info || {};
    var scrub = Plan.scrubber(Views.known());
    var last = Views.logFor(null, 5);
    var lines = [
      '’Gansett Tech Inventory problem report (AI-safe)',
      'Time: ' + now_().toISOString(),
      'Technician: [' + Views.hash(tech.email) + ']',
      'Page: ' + String(info.page || '').slice(0, 100),
      'Google Admin writes: ' + (Actions.writesOn() ? 'on' : 'off'),
      'Services: ' + Settings.servicesMode(),
      'Error: ' + String(info.error || '').slice(0, 1000),
      'Doing: ' + String(info.doing || '').slice(0, 500),
      'Typed: ' + String(info.typed || '').slice(0, 300),
      'Last 5 Log entries:'
    ].concat(last.map(function (r) {
      return '  ' + [r.when, r.action, r.serial, r.system, r.field, r.old, '->', r['new'], r.result].join(' | ');
    }));
    return {
      text: lines.map(scrub).join('\n'),
      warning: 'Names the tool does not know (a nickname, a first name on its own) are not caught. Read it before you share it.'
    };
  },

  // Management -> Status (T37).
  status: function () {
    var waiting = Store.read('Waiting');
    return {
      writes: Actions.writes(),
      waiting: waiting.length,
      copies: Copies.NAMES.map(Copies.status),
      alerts: Copies.alertTo().length,
      exports: Views.exportsState(),
      services: Settings.servicesMode(),
      runsAs: String(Session.getEffectiveUser().getEmail() || ''),
      district: Views.districtStatus(),
      log: LogSize.status(),
      jobs: Jobs.running().map(function (j) { return { name: j.name, chunks: j.chunks, started: j.started }; })
    };
  }
};
