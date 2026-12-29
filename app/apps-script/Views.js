// Views: what the page reads. Search list, device and user pages, the Meraki
// lookup, the Log, exports (full and AI-safe), hash lookup, the AI-safe
// problem report and Management -> Status. Nothing here writes the record.

var Views = {
  // Management -> Status -> Test connections: one small read from each system. Each says what it read, and a system that answers but shows the
  // tool nothing (a role that covers no OU, a wrong Meraki organization, an IIQ record with no Grade) is not "Answered": it fails, in words.
  testConnections: function () {
    var many = function (n, more, what) { return 'Answered: read ' + n + ' ' + what + (more ? ' on the first page; more follow' : '') + '.'; };
    var tries = [
      ['Google Admin devices', function () {
        var p = Services.gadmin().listDevices({ maxResults: 100 }), n = p.chromeosdevices.length;
        return n ? { ok: true, text: many(n, p.nextPageToken, n === 1 ? 'Chromebook' : 'Chromebooks') }
          : { ok: false, text: 'Google Admin answered, but shows the tool no Chromebook: the tool account\u2019s role may cover no OU (app/SETUP.md, the role).' };
      }],
      ['Google Admin users', function () {
        var p = Services.gadmin().listUsers({ maxResults: 100 }), n = p.users.length;
        return n ? { ok: true, text: many(n, p.nextPageToken, n === 1 ? 'user' : 'users') }
          : { ok: false, text: 'Google Admin answered, but shows the tool no user: the tool account\u2019s role may cover no OU (app/SETUP.md, the role).' };
      }],
      ['PDQ', function () {
        var p = Services.pdq().listDevices({ maxResults: 100 }), n = p.data.length;
        return n ? { ok: true, text: many(n, p.nextPageToken, n === 1 ? 'device' : 'devices') }
          : { ok: false, text: 'PDQ answered, but lists no device: check that the key may read devices (devices:read).' };
      }],
      ['Meraki', function () {
        // A wrong organization ID or a key with no access answers 404, the same as a MAC Meraki never saw: the networks must come back.
        var n = Copies.merakiReady();
        return { ok: true, text: 'Answered: the organization has ' + n + (n === 1 ? ' network.' : ' networks.') };
      }],
      ['IIQ users', function () {
        var p = Services.iiqUsers().listUserRecords({ maxResults: 100 }), list = p.users, n = list.length;
        if (!n) return { ok: false, text: 'IIQ answered, but lists no user: check the token and the site ID. ' + (p.odd || '') };
        var students = list.filter(function (u) { return /student/i.test(u.RoleName || ''); });
        if (students.length && !students.some(function (u) { return u.Grade !== undefined && u.Grade !== ''; })) {
          return { ok: false, text: 'IIQ answered with ' + n + ' users, but its records carry no Grade for any of the ' + students.length + ' students among them: grades would be guessed from the email.' };
        }
        return { ok: true, text: many(n, p.nextPageToken, n === 1 ? 'user record' : 'user records') };
      }],
      ['Dell warranty', function () { Services.dell().getWarranties(['TESTCONN1']); return { ok: true, text: 'Answered.' }; }]
    ];
    return { mode: Settings.servicesMode(), results: tries.map(function (t) {
      try { var r = t[1](); return { system: t[0], ok: r.ok, text: r.text }; }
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
    var flagged = Flags.namesByPerson(); // T85: the flag chip and the flag filter
    var rows = devices.filter(function (d) { return !school || d.school === school; }).map(function (d) {
      var row = Views.listRow(d, find(d.person), g[d.serial], w[d.serial]);
      if (d.person && flagged[d.person]) row.flags = flagged[d.person];
      return row;
    });
    // Deleted devices (T47): a group of their own in Search, below the devices in inventory.
    // A deleted device has no user, room or number of its own (T49): person, name, lastRoom and lastNumber
    // are what it last had, from history (the "Last had" part of Last_Known), so a search for that person
    // still finds it and the page says "Last assigned to ...".
    var gone = Store.read('Deleted_Devices').filter(function (a) { return !school || a.school === school; }).map(function (a) {
      var had = Actions.parseHad(a.lastKnown) || { person: '', room: '', number: '' };
      return { serial: a.serial, school: a.school, role: a.role, number: a.number, model: Views.deletedModel(a), room: a.room,
        person: had.person, name: Views.displayName(find(had.person)), deviceName: a.name || '', lastRoom: had.room, lastNumber: had.number,
        deleted: a.deleted, reason: a.reason, deletedBy: a.deletedBy || '' };
    });
    gone.sort(function (x, y) { return String(y.deleted).localeCompare(String(x.deleted)); });
    return {
      school: school,
      devices: rows,
      deleted: gone,
      people: people.map(function (p) { return Views.personRow_(p, flagged); }),
      flagList: Flags.list(),
      copies: Copies.NAMES.map(Copies.status).map(function (s) { return { name: s.name, label: s.label, lastGood: s.lastGood, stale: s.stale, state: s.state }; })
    };
  },

  // One person as Search's list (and the dialogs' people, Dialogs.people) hold them.
  personRow_: function (p, flagged) {
    var o = { email: p.email, name: (p.firstName + ' ' + p.lastName).trim(), role: p.role, grade: p.grade,
      school: p.school, secondId: p.secondId, suspended: p.suspended === 'yes', transition: p.transition === 'yes' };
    if (Core.isManual(p)) o.manual = true; // T85, rule 96: shown with a "manual" chip
    if (flagged[p.email]) o.flags = flagged[p.email];
    return o;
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
      warrantyEnd: d.warrantyEnd, notes: String(d.notes || '').slice(0, 120),
      person: d.person, name: Views.displayName(p), grade: p ? p.grade : '',
      personRole: p ? p.role : '', personSchool: p ? p.school : '', secondId: p ? p.secondId || '' : '',
      kind: kind, model: (g && g.model) || (w && w.model) || d.model || '', deviceName: d.name || '',
      ou: g ? g.orgUnit : '', status: g ? g.status : '', hostname: w ? w.hostname : '',
      lastActive: g ? g.lastActive : w ? localDay_(w.lastSeen) : '',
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
  // A manual user (rule 96) shows as "Max Chilton (manual)" wherever a name is text, as Google Admin's annotated user does.
  displayName: function (p) { return p ? Views.plainName(p) + (p.former ? ' (former)' : Core.isManual(p) ? ' (manual)' : '') : ''; },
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
      // Not an error: Search asks this for any word that matches nobody, and a thrown message would carry the word to the execution log.
      // The page shows the technician what they typed from its own copy.
      if (!deleted) return { notFound: true };
    }
    var rec = d || deleted;
    var peopleRows = Store.read('People');
    var byEmail = Views.byKey(peopleRows, 'email');
    var nameFor = Views.namer(byEmail);
    var person = Actions.person(byEmail[rec.person]);
    var had = deleted ? Actions.parseHad(deleted.lastKnown) : null; // a deleted device's last user, room and number, from history (T49)
    var g = Store.read('GAdmin_Copy').filter(function (x) { return x.serial === serial; })[0] || null;
    var w = Store.read('PDQ_Copy').filter(function (x) { return x.serial === serial; })[0] || null;
    var devices = Store.read('Devices');
    var view = {
      serial: serial, inInventory: !!d,
      deleted: deleted ? { deleted: deleted.deleted, reason: deleted.reason, txId: deleted.txId, deletedBy: deleted.deletedBy || '',
        lastKnown: Actions.withoutHad(deleted.lastKnown), lastHad: had } : null,
      record: Views.clean(rec), person: person,
      expected: Plan.gadminTarget(rec, person, g && g.annotatedUser),
      // A Windows device (PDQ lists it, Google Admin does not) is never moved by the tool: its page says what to move by hand (T57).
      adOu: d && w && !g ? Plan.adText(rec.role, rec.school) : '',
      gadminCopy: g ? Views.clean(g) : null, pdqCopy: w ? Views.clean(w) : null,
      live: Views.live(serial),
      waiting: Store.read('Waiting').some(function (x) { return x.serial === serial; }),
      // Why this device's write waits (the device card says so, in the order of GAdminQueue.waitReason): the writes switch, an admin's approval, or just its turn in the queue
      waitWhy: (function () {
        var mine = Store.read('Waiting').filter(function (x) { return x.serial === serial; }), needed = GAdminQueue.approval().needed;
        return !mine.length ? '' : !Actions.switchOn() ? 'off' : mine.some(function (x) { return GAdminQueue.holds_(x, needed); }) ? 'approval' : 'queue';
      })(),
      queuedFields: Object.keys(GAdminQueue.queuedFields(Store.read('Waiting').filter(function (x) { return x.serial === serial; }))[serial] || {}), // the GAdmin fields the tool has queued (D9)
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
    Views.addNames(view.names, view.log.concat([{ person: rec.person }, { person: had ? had.person : '' }], view.deleted ? [{ tech: view.deleted.deletedBy }] : []), nameFor);
    return view;
  },

  // The page's today (the fakes' today in a test copy), as YYYY-MM-DD.
  today: function () { return today_(); },

  // USAGE_DAYS of the Usage tab (one row per active day: the device's latest user that day, and minutes),
  // oldest first, for the rows keep(row) says. The page draws the 30-day strip and the Use lists from it.
  USAGE_DAYS: 30,
  usage: function (keep) {
    var from = addDays_(Views.today(), -(Views.USAGE_DAYS - 1));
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
      Debug.write('warn', 'live', 'live read failed for ' + serial + ': ' + Debug.what(e));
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
        Debug.write('warn', 'network', 'Meraki lookup failed for ' + serial + ': ' + Debug.what(e));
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
      if (!out.ap && best.recentDeviceMac) {
        // The documented answer holds the access point's MAC, not its name: one more lookup (cached), and no name when Meraki cannot say.
        try { out.ap = Copies.apNames([best.recentDeviceMac])[Copies.macKey_(best.recentDeviceMac)] || ''; }
        catch (e) { Debug.write('warn', 'network', 'Meraki access point name lookup failed: ' + Core.scrub(e && e.message)); }
      }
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
      var da = localDay_(a.when), db = localDay_(b.when);
      return da !== db ? (da < db ? 1 : -1) : a.rank - b.rank;
    });
    out.seenBy = seenBy.map(function (s) { return { source: s.source, when: s.when, where: s.where }; });
    // T32 default conflict rule: sources more than 3 days apart are both shown (as now) and called out.
    if (seenBy.length > 1) {
      var gap = Math.round((Date.parse(localDay_(seenBy[0].when)) - Date.parse(localDay_(seenBy[seenBy.length - 1].when))) / 86400000);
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

  /**
   * What Meraki knows about one MAC a technician has typed for a device (T63, ADR-0005 rule 53): read-only, the same
   * clients/search call as the Network card, never stored. When it finds the client it offers the client's own name
   * for the device: the description set in Meraki (which Meraki starts from the DHCP hostname), else the DHCP
   * hostname, else the mDNS name. The page fills the Name box with it; the technician keeps, changes or ignores it.
   * A MAC Meraki has never seen, or Meraki not answering, is said and never blocks the form.
   * @param {string} typed what was typed in the MAC box
   * @return {{ok: boolean, message?: string, mac?: string, failed?: boolean, seen?: boolean, name?: string, nameFrom?: string,
   *   manufacturer?: string, network?: string, ssid?: string, lastSeen?: string}}
   */
  merakiClient: function (typed) {
    var mac = Actions.mac(typed);
    if (!mac) return { ok: false, message: 'A MAC is 12 hex digits, like 00:1a:2b:3c:4d:5e.' };
    var found = null;
    try {
      found = Services.meraki().searchClient(mac);
    } catch (e) {
      Debug.write('warn', 'merakiClient', 'Meraki lookup failed: ' + Debug.what(e));
      return { ok: true, mac: mac, failed: true, seen: false, name: '' };
    }
    var records = ((found && found.records) || []).slice().sort(function (a, b) { return (Number(b.lastSeen) || 0) - (Number(a.lastSeen) || 0); });
    if (!records.length) return { ok: true, mac: mac, failed: false, seen: false, name: '' };
    var out = { ok: true, mac: mac, failed: false, seen: true, name: '', nameFrom: '', manufacturer: found.manufacturer || '' };
    var best = records[0];
    out.network = best.network ? best.network.name : '';
    out.ssid = best.ssid || '';
    out.lastSeen = Number(best.lastSeen) ? new Date(Number(best.lastSeen) * 1000).toISOString() : '';
    // The newest sighting that carries a name wins; within one, the order above.
    records.some(function (r) {
      return ['description', 'dhcpHostname', 'mdnsName'].some(function (k) {
        var n = Actions.name(r[k]);
        if (n) { out.name = n; out.nameFrom = k; }
        return !!n;
      });
    });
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
    var google = null, manual = Core.isManual(p);
    try {
      // A manual user is never matched to Google Admin (rule 96): no lookup, no card.
      var u = manual ? null : Services.gadmin().getUser(email);
      if (u) google = { orgUnit: u.orgUnitPath, lastLogin: u.lastLoginTime || '', created: u.creationTime || '', suspended: !!u.suspended };
    } catch (e) {
      Debug.write('warn', 'personPage', 'GAdmin user read failed for ' + Debug.token(email) + ': ' + Debug.what(e));
      google = { error: true };
    }
    var view = {
      person: person, manual: manual, note: manual ? p.note : '', flags: Flags.forPerson(email, Views.namer(byEmail)),
      gradeSource: p.gradeSource, schoolSource: p.schoolSource, refreshed: p.refreshed,
      expectedOu: devices.length ? Core.ouFor({ role: 'assigned', school: devices[0].school }, person) : Core.ouFor({ role: 'assigned', school: person.school }, person),
      devices: devices, latestUserOn: signedIn, google: google,
      log: Views.logOfPerson_(email),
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
      var hits = Store.logRowsOf(key, [match[key]]);
      rows = Store.readLogRows(hits.slice(-n));
    }
    return rows.reverse().map(Views.clean);
  },

  // A person's newest entries (300): their own and, when a join moved a manual user or a renamed address into them (ManualUsers.join),
  // the old key's, so the history that stayed with the old key reads with the person it now belongs to.
  logOfPerson_: function (email) {
    var own = Views.logFor({ person: email });
    var froms = {};
    own.forEach(function (r) { if (r.field === 'joined from' && r.old && r.old !== email) froms[r.old] = true; });
    var rows = own;
    Object.keys(froms).forEach(function (k) { rows = rows.concat(Views.logFor({ person: k })); });
    if (rows === own) return own;
    var seen = {};
    return rows.filter(function (r) { var id = r.txId + '|' + r.when + '|' + r.field + '|' + r.person + '|' + r.serial + '|' + r.old + '|' + r['new']; if (seen[id]) return false; seen[id] = true; return true; })
      .sort(function (a, b) { return a.when < b.when ? 1 : a.when > b.when ? -1 : 0; }).slice(0, 300);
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

  // The key, and the token of each distinct value hashed so far, for THIS EXECUTION only (review 2, architecture M7): a Log export hashes
  // about five person cells a row (108,000 on a 20,000-row Log), and each used to read the Script Property and compute an HMAC, though
  // the same few hundred people repeat. The memo lives in this variable and nowhere else: not in the cache or a Script Property, never
  // logged, never in an answer to the page. Apps Script starts every execution on fresh globals; beginExecution_ (Gate.js) and
  // changeHashKey clear it for node, which keeps one context across calls, and it is only kept inside Store.memoize (an execution).
  hashMemo_: null,

  hashKey: function () {
    var memo = Views.hashMemo_;
    if (memo) return memo.key;
    var key = Settings.get('HASH_KEY');
    if (!key) { key = Utilities.getUuid() + Utilities.getUuid(); Settings.set('HASH_KEY', key); }
    if (Store.memoDepth_ > 0) Views.hashMemo_ = { key: key, tokens: Object.create(null) };
    return key;
  },

  // The 8-character token for a value (a name, email or number), case-blind.
  hash: function (value) {
    var v = String(value == null ? '' : value).trim().toLowerCase();
    if (!v) return '';
    var key = Views.hashKey(), memo = Views.hashMemo_;
    if (memo && v in memo.tokens) return memo.tokens[v];
    var token = Plan.token8(Utilities.computeHmacSha256Signature(v, key));
    if (memo) memo.tokens[v] = token;
    return token;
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

  // What the AI-safe files check coded values against (Plan.aiSafeTable): the models Google Admin and PDQ report, the OUs Google Admin
  // has, the schools and flags the district keeps, and whether a text is as long as a student number or staff ID.
  aiContext: function () {
    var ctx = { models: {}, ous: {}, ouPatterns: [], serials: {}, schools: {}, flags: {}, rooms: Rooms.keys(), idLike: function (v) { return District.fits('studentDigits', v) || District.fits('staffDigits', v); } };
    ['GAdmin_Copy', 'PDQ_Copy'].forEach(function (tab) {
      Store.read(tab).forEach(function (r) {
        var m = String(r.model || '').trim();
        if (m) ctx.models[m] = 1;
        if (r.serial) ctx.serials[String(r.serial).toUpperCase()] = 1;
      });
    });
    ['Devices', 'Deleted_Devices'].forEach(function (tab) {
      Store.read(tab).forEach(function (r) {
        if (r.serial) ctx.serials[String(r.serial).toUpperCase()] = 1;
      });
    });
    // The OUs the district's own settings name (Management → Schools), not every OU Google Admin has: Google can hold one made for a
    // single person. The class-year pattern stands for that OU of any year.
    Schools.list().forEach(function (s) {
      ctx.schools[s.code] = 1;
      [s.staffOu, s.transitionOu].concat(Object.keys(s.roleOus || {}).map(function (r) { return s.roleOus[r]; })).forEach(function (o) { if (o) ctx.ous[Plan.ouKey(o)] = 1; });
      if (s.studentOu) {
        var parts = String(s.studentOu).split(Core.CLASS_YEAR_TOKEN).map(function (x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
        ctx.ouPatterns.push(new RegExp('^' + parts.join('\\d{4}') + '$', 'i'));
      }
    });
    String(District.get().values.flags || '').split(/\s*,\s*/).forEach(function (f) { if (f) ctx.flags[f] = 1; });
    return ctx;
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
    return Views.deliver(Views.file('log', kind, table), to, tech, kind);
  },

  // Management -> Exports: Devices, Deleted_Devices, People, Techs or Models.
  exportTable: function (tech, name, kind, to) {
    Views.checkFull(tech, kind);
    if (name === 'Models') {
      var models = Models.table(), codedModels = Plan.AI_COLUMNS.Models;
      models.kinds = models.header.map(function (h) { return codedModels[h] || 'free'; });
      return Views.deliver(Views.file('models', kind, models), to, tech, kind);
    }
    // One hash stands for a person: the email's. A first-name and a last-name hash of their own would be the same token for every
    // person with that name, so a list of names with school and grade could be matched on the pattern of repeats, with no key (review 3, M2).
    // The staff or student number is a second keyed hash of the same person; neither can be matched without the key. Look up a hash turns
    // either back into the person.
    var PERSON_COLS = { People: ['Email', 'Second_ID', 'Google_Id'], Devices: ['Person'], Deleted_Devices: ['Person', 'Deleted_By'], Techs: ['Email'],
      Former_People: ['Email', 'Second_ID', 'Google_Id'], Person_Flags: ['Person', 'Set_By'] };
    if (!PERSON_COLS[name]) throw Debug.userError('No such table to export.');
    var head = Schema.tabs[name];
    var header = [], kinds = [], coded = Plan.AI_COLUMNS[name] || {};
    // A person's first name and surname are not in an AI-safe file at all: as a shape they would still give each name's length, and a
    // list of names with school and grade could be matched on that (review 3, M2 and m5).
    var NAME_COLS = (name === 'People' || name === 'Former_People') ? ['First_Name', 'Last_Name'] : [];
    head.forEach(function (h) {
      header.push(h); kinds.push(NAME_COLS.indexOf(h) >= 0 ? 'omit' : coded[h] || 'free');
      if (PERSON_COLS[name].indexOf(h) >= 0) { header.push(h + ' hash'); kinds.push('hash'); }
    });
    var rows = Store.read(name).map(function (r) {
      var row = [];
      head.forEach(function (h) {
        var v = r[Schema.key(h)];
        row.push(v);
        if (PERSON_COLS[name].indexOf(h) >= 0) row.push(v ? Views.hash(v) : '');
      });
      return row;
    });
    return Views.deliver(Views.file(name.toLowerCase(), kind, { header: header, rows: rows, kinds: kinds }), to, tech, kind);
  },

  // Where an export goes. Default: the page downloads it. 'drive': a file in the exports folder (Exports.js, rule 78): outside the
  // data folder, shared with the technician who saved it, one Log line; the content stays in Drive and is not sent back to the page.
  deliver: function (file, to, tech, kind) {
    if (to !== 'drive') return file;
    return Exports.save(tech, file, kind);
  },

  // Rule 78: any technician may export a full file unless an admin has switched that to admins only (open by default).
  checkFull: function (tech, kind) {
    if (kind !== 'full' && kind !== 'ai') throw Debug.userError('Pick a full or an AI-safe export.');
    if (kind === 'full' && Exports.who() === 'admins' && !tech.admin) throw Debug.userError('Only admins may export full files.');
  },

  file: function (name, kind, table) {
    if (kind === 'ai') table = Plan.aiSafeTable(table, Views.aiContext()); // an allow-list: coded columns only, free text as its shape
    var day = today_();
    return { filename: 'gansett-' + name + '-' + (kind === 'ai' ? 'ai-safe-' : 'full-') + day + '.csv', csv: Plan.csv(table), rows: table.rows.length };
  },

  // Look up a hash (T09 round 28): what it stands for, for signed-in technicians.
  // T14 round 37: who may export full files (with names); open to every technician from 2026-12-22 (rule 78). AI-safe files are always open to every technician.
  setExports: function (tech, full) {
    var was = Exports.who();
    if (full !== 'technicians' && full !== 'admins') throw Debug.userError('Pick admins only or all technicians.');
    var now = full;
    if (was === now) return Views.exportsState();
    var tx = Store.tx(tech.email, 'Full exports: ' + now);
    tx.log({ system: 'Setting', field: 'full exports', old: was, 'new': now });
    // The Log row first, the property after, both inside the lock: a lock that stays busy answers "Busy" with nothing changed, and a
    // kill between the two leaves a Log row for a setting that did not move (the safe side), never a change nothing logged.
    Store.withLock(function () { Store.commit(tx); Settings.set('FULL_EXPORTS', now); });
    return Views.exportsState();
  },

  // T14 round 37: a new hash key. Hashes are made when a file is exported and are
  // never stored, so nothing needs rewriting; files exported before cannot be
  // looked up any more. Logged without the key; cannot be undone.
  changeHashKey: function (tech) {
    Views.hashKey();
    var tx = Store.tx(tech.email, 'Change the hash key');
    tx.log({ system: 'Setting', field: 'hash key', old: '(old key)', 'new': '(new key)' });
    Store.withLock(function () { // the Log row first, then the key (see setExports)
      Store.commit(tx);
      Settings.set('HASH_KEY', Utilities.getUuid() + Utilities.getUuid());
      Views.hashMemo_ = null; // what this execution remembered was made with the old key
      Settings.set('HASH_KEY_CHANGED', now_().toISOString());
    });
    return Views.exportsState();
  },

  // Status: where the district's values come from (the District tab or the samples).
  districtStatus: function () {
    var d = District.get();
    return { source: d.source, problems: d.problems, tab: DISTRICT_TAB_ };
  },

  exportsState: function () {
    return {
      full: Exports.who(), dflt: 'technicians', folders: Exports.state(),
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

  // The page names (a tab, and the kind of page open on it) and the tool's own fixed messages that an AI-safe problem report may quote.
  REPORT_PAGES: /^(?:search|audit|management|log|calendar)(?:\/(?:device|user|person|deleted|spare))?$/,
  REPORT_ERRORS: ['Not signed in as a tech. Ask an admin to add you.', 'Only admins can do that.', 'Only the tool account can run that.', 'Only a timed job can run that.'],

  // AI-safe problem report (T15, T37; review 2, B1): what went wrong, with nothing a person typed or a person's name in it. The page
  // and the tool's own fixed messages are quoted; the error's other words, what the technician was doing and what they typed
  // are given as their shape (lengths and counts), and the last five Log entries keep their coded columns only.
  // The error's reference (ref abcdefgh) is quoted: it finds the line in the Debug_Log tab.
  problemReport: function (tech, info) {
    info = info || {};
    var ctx = Views.aiContext(), shape = function (v) { return Core.shape(String(v == null ? '' : v).slice(0, 1000)); };
    var last = Views.logFor(null, 5);
    var error = String(info.error == null ? '' : info.error).trim();
    var page = String(info.page == null ? '' : info.page);
    var lines = [
      '’Gansett Tech Inventory problem report (AI-safe)',
      'Time: ' + now_().toISOString(),
      'Technician: [' + Views.hash(tech.email) + ']',
      'Page: ' + (Views.REPORT_PAGES.test(page) ? page : shape(page)),
      'Google Admin writes: ' + (Actions.writesOn() ? 'on' : 'off'),
      'Services: ' + Settings.servicesMode(),
      'Error: ' + (/^Something went wrong \(ref [a-z]{8}\)\.?$/.test(error) || Views.REPORT_ERRORS.indexOf(error) >= 0 ? error : shape(error)),
      'Doing: ' + shape(info.doing),
      'Typed: ' + shape(info.typed),
      'Last 5 Log entries:'
    ].concat(last.map(function (r) {
      var kind = Plan.aiFieldKind(r.system, r.field), value = function (v) { return r.field === 'person' ? (v ? '[' + Views.hash(v) + ']' : '') : Plan.aiValue(kind, v, ctx); };
      return '  ' + [Plan.aiValue('datetime', r.when, ctx), Plan.aiValue('action', r.action, ctx), Plan.aiValue('serial', r.serial, ctx), Plan.aiValue('systems', r.system, ctx),
        Plan.aiValue('field', r.field, ctx), value(r.old), '->', value(r['new']), Plan.aiValue('result', r.result, ctx)].join(' | ');
    }));
    return {
      text: lines.join('\n'),
      warning: 'What you typed, what you were doing and the words of the error are not quoted: only their shape is. The Log entries show coded values only. Read it before you share it.'
    };
  },

  // Management -> Status (T37).
  status: function () {
    var queue = GAdminQueue.progress();
    return {
      writes: Actions.writes(),
      waiting: queue.waiting, // devices that wait for Google Admin (a device may have more than one Waiting row)
      gadmin: { queue: queue, approval: GAdminQueue.approval(), fails: GAdminQueue.fails(), failStop: GAdminQueue.failStop(), bigRun: GAdminQueue.bigRun(), alerts: GAdminQueue.alertTo().length },
      copies: Copies.NAMES.map(Copies.status),
      alerts: Copies.alertTo().length,
      exports: Views.exportsState(),
      services: Settings.servicesMode(),
      runsAs: String(Session.getEffectiveUser().getEmail() || ''),
      district: Views.districtStatus(),
      log: LogSize.status(),
      jobs: Jobs.running().map(function (j) { return { name: j.name, chunks: j.chunks, started: j.started }; }),
      builds: Jobs.buildStatus(), // is the page the version the timed jobs run? (SETUP.md, rolling back)
      heartbeat: Jobs.heartbeatStatus() // the trigger that runs the jobs: without it a copy or the Google Admin drain never moves
    };
  }
};
