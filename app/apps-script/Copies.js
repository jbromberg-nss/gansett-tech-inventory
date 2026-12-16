// Copies: the nightly copies of GAdmin devices, PDQ devices and the user list
// (GAdmin users + IIQ user records), run as chunked jobs (Jobs.js). A copy
// never writes the Log (T15) and never changes the master record's devices.
//
// Each chunk reads one page from the outside system and upserts it by key, so
// readers never see a half-empty tab. At the end, rows the run did not see are
// removed (a device gone from GAdmin). People is different: a person the whole
// run no longer sees moves to Former_People (name, role, school, grade, the day),
// because the record and the Log may still name them (T48); a bad read never does that.
//
// Status (T37): COPY:<name> in Script Properties holds the last good copy, the
// state, the row count and an identity-free error.

var Copies = {
  NAMES: ['gadminDevices', 'pdqDevices', 'people', 'merakiLoaners', 'merakiClients'],
  LABELS: { gadminDevices: 'Google Admin devices', pdqDevices: 'PDQ devices', people: 'Users (Google Admin and IIQ)', merakiLoaners: 'Meraki (loaners and equipment)', merakiClients: 'Meraki (clients nobody claims)' },
  // How old a good copy may be before Status calls it stale (T37 thresholds are
  // still open: one day, plus the weekend for PDQ).
  STALE_HOURS: { gadminDevices: 26, pdqDevices: 74, people: 26, merakiLoaners: 26, merakiClients: 26 },

  status: function (name) {
    var raw = Settings.get('COPY:' + name);
    var s = raw ? JSON.parse(raw) : { lastGood: '', state: 'never', rows: 0 };
    var job = Jobs.load('copy-' + name);
    if (job && !job.done && !job.cancelled && !job.failed) s.state = 'running';
    s.name = name;
    s.label = Copies.LABELS[name];
    var age = s.lastGood ? (now_().getTime() - Date.parse(s.lastGood)) / 3600000 : null;
    s.stale = age === null || age > Copies.STALE_HOURS[name];
    return s;
  },

  record: function (name, fields) {
    var s = Copies.status(name);
    delete s.name; delete s.label; delete s.stale;
    Object.keys(fields).forEach(function (k) { s[k] = fields[k]; });
    Settings.set('COPY:' + name, JSON.stringify(s));
  },

  // T37: a failed copy emails the ALERT_EMAILS addresses, at most once a day
  // per copy. Empty setting: no email. Only district addresses; the text holds
  // the scrubbed error and the copy's name, nothing about students or staff.
  alert: function (name, error) {
    var to = Copies.alertTo();
    if (!to.length) return false;
    var s = Copies.status(name), today = now_().toISOString().slice(0, 10);
    if (s.alertedOn === today) return false;
    try {
      MailApp.sendEmail({ to: to.join(','), subject: '\u2019Gansett Tech Inventory: the ' + s.label + ' copy failed',
        body: 'The nightly copy "' + s.label + '" failed at ' + now_().toISOString() + ':\n\n' + error + '\n\n' +
          'Last good copy: ' + (s.lastGood || 'never') + '. Until a run works, Audit and the device pages use that copy.\n' +
          'Management \u2192 Status has a "Try again now" button.\n\nYou get this because your address is in the ALERT_EMAILS setting.' });
      Copies.record(name, { alertedOn: today });
      return true;
    } catch (e) {
      Debug.write('warn', 'copies', 'alert email failed: ' + Core.scrub(e && e.message));
      return false;
    }
  },

  alertTo: function () {
    return String(Settings.get('ALERT_EMAILS') || '').toLowerCase().split(/[\s,;]+/).filter(function (a) {
      return /^[a-z0-9._%+-]+@[a-z0-9.-]+$/.test(a) && a.split('@')[1] === Core.DOMAIN;
    });
  },

  start: function (name) {
    if (Copies.NAMES.indexOf(name) < 0) throw Debug.userError('No such copy.');
    return Jobs.start('copy-' + name, { name: name });
  },

  startAll: function () {
    Copies.NAMES.forEach(function (n) {
      try { Copies.start(n); } catch (e) { Debug.write('warn', 'copies', 'could not start ' + n + ': ' + (e && e.message)); }
    });
  },

  // One chunk of a copy. state.cursor: { phase, token, stamp, rows }.
  chunk: function (state) {
    var name = state.params.name;
    var c = state.cursor || { phase: 'first', token: '', stamp: now_().toISOString(), rows: 0 };
    try {
      c = Copies.steps[name](c);
    } catch (e) {
      var err = Core.scrub(e && e.message);
      Copies.record(name, { state: 'failed', error: err, failedAt: now_().toISOString() });
      Copies.alert(name, err);
      throw e;
    }
    state.cursor = c;
    if (c.phase === 'done') {
      state.done = true;
      Copies.record(name, { state: 'ok', lastGood: c.stamp, rows: c.rows, error: '' });
    }
    return state;
  },

  steps: {
    gadminDevices: function (c) {
      if (c.phase === 'sweep') {
        var cutoff = new Date(now_().getTime() - Copies.USAGE_DAYS * 86400000).toISOString().slice(0, 10);
        Store.withLock(function () {
          Store.deleteWhere('Usage', function (r) { return r.date < cutoff; });
          Store.deleteWhere('OU_Copy', function (r) { return r.copied !== c.stamp; });
        });
        return Copies.sweep('GAdmin_Copy', c);
      }
      if (!c.ous) { // the org units once a run, with the first page
        var ous = (Services.gadmin().listOrgUnits({ orgUnitPath: '/', type: 'all' }).organizationUnits || []).map(function (o) { return { path: o.orgUnitPath }; });
        Store.withLock(function () { Store.upsert('OU_Copy', 'path', ous, c.stamp); });
        c.ous = true;
      }
      var page = Services.gadmin().listDevices({ maxResults: 300, pageToken: c.token || undefined });
      var recs = Copies.markDupes('GAdmin_Copy', (page.chromeosdevices || []).map(Copies.gadminRow), c.stamp);
      // The first night a device is seen disabled (register: "disabled, online again").
      var before = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
      recs.forEach(function (r) {
        var o = before[r.serial];
        r.disabledSeen = r.status !== 'DISABLED' ? '' : o && o.status === 'DISABLED' && o.disabledSeen ? o.disabledSeen : c.stamp;
      });
      Store.withLock(function () {
        Store.upsert('GAdmin_Copy', 'serial', recs, c.stamp);
        Copies.recordUsage(page.chromeosdevices || []);
      });
      c.rows += recs.length;
      c.token = page.nextPageToken || '';
      c.phase = c.token ? 'pages' : 'sweep';
      return c;
    },

    pdqDevices: function (c) {
      if (c.phase === 'sweep') return Copies.sweep('PDQ_Copy', c);
      var page = Services.pdq().listDevices({ maxResults: 100, pageToken: c.token || undefined });
      var recs = (page.data || []).map(function (d) {
        return {
          serial: String(d.serialNumber || '').toUpperCase(), hostname: d.name || '', model: d.model || '',
          lastUser: String(d.lastUser || d.currentUser || '').replace(/^.*\\/, '').toLowerCase(),
          lastSeen: d.lastSeenAt || '', mac: String(d.macAddress || '').toLowerCase(),
          localUser: Copies.isLocalUser(d.lastUser || d.currentUser, d.name) ? 'yes' : '',
          chassis: [].concat(d.chassis || []).join(', ')
        };
      }).filter(function (r) { return r.serial; });
      recs = Copies.markDupes('PDQ_Copy', recs, c.stamp);
      Store.withLock(function () { Store.upsert('PDQ_Copy', 'serial', recs, c.stamp); });
      c.rows += recs.length;
      c.token = page.nextPageToken || '';
      c.phase = c.token ? 'pages' : 'sweep';
      return c;
    },

    // Meraki is asked one MAC at a time, so only the loaners that should stay
    // at school are copied (Audit.stayLoaner), 40 a chunk, with the MACs the
    // other copies hold. The newest record across networks and MACs wins.
    merakiLoaners: function (c) {
      if (c.phase === 'sweep') return Copies.sweep('Meraki_Copy', c);
      var g = Views.byKey(Store.read('GAdmin_Copy'), 'serial'), w = Views.byKey(Store.read('PDQ_Copy'), 'serial');
      var devs = Views.byKey(Store.read('Devices'), 'serial');
      // Also disabled devices and deleted lost ones (register: "online again").
      var lost = Views.byKey(Store.read('Deleted_Devices').filter(function (a) { return /^lost/i.test(a.reason || '') && !devs[a.serial]; }), 'serial');
      var list = Object.keys(devs).filter(function (s) { return Audit.stayLoaner(devs[s]) || devs[s].mac || (g[s] && g[s].status === 'DISABLED'); })
        .concat(Object.keys(lost)).sort();
      var start = Number(c.token || 0);
      var recs = list.slice(start, start + 40).map(function (serial) {
        var macs = [g[serial] && g[serial].wifiMac, g[serial] && g[serial].ethernetMac, w[serial] && w[serial].mac, (devs[serial] || lost[serial]).mac].filter(function (m, i, a) { return m && a.indexOf(m) === i; });
        var best = null;
        macs.forEach(function (mac) {
          var r = Services.meraki().searchClient(mac);
          ((r && r.records) || []).forEach(function (q) { if (!best || Number(q.lastSeen) > Number(best.lastSeen)) best = q; });
        });
        return { serial: serial, mac: macs[0] || '', lastSeen: best ? new Date(Number(best.lastSeen) * 1000).toISOString() : '',
          network: best && best.network ? best.network.name : '', ap: best ? best.recentDeviceName || '' : '', ssid: best ? best.ssid || '' : '' };
      });
      Store.withLock(function () { Store.upsert('Meraki_Copy', 'serial', recs, c.stamp); });
      c.rows += recs.length;
      c.token = start + 40 < list.length ? String(start + 40) : '';
      c.phase = c.token ? 'pages' : 'sweep';
      return c;
    },

    // One Meraki network per chunk: its clients from the last 7 days that no
    // record, GAdmin or PDQ MAC claims, phones and guests left out (T31).
    merakiClients: function (c) {
      if (c.phase === 'sweep') return Copies.sweep('Meraki_Unclaimed', c);
      if (!c.nets) c.nets = (Services.meraki().listNetworks() || []).map(function (n) { return { id: n.id, name: n.name }; });
      var i = Number(c.token || 0), net = c.nets[i];
      if (net) {
        var known = Audit.knownMacs();
        var recs = (Services.meraki().listNetworkClients(net.id) || []).filter(function (x) { return Audit.unclaimed(x, known); }).map(function (x) {
          return { mac: Actions.mac(x.mac), network: net.name, description: x.description || '', manufacturer: x.manufacturer || '', os: x.os || '',
            ssid: x.ssid || '', switchport: x.switchport || '', ip: x.ip || '', firstSeen: Copies.when(x.firstSeen), lastSeen: Copies.when(x.lastSeen) };
        });
        Store.withLock(function () { Store.upsert('Meraki_Unclaimed', 'mac', recs, c.stamp); });
        c.rows += recs.length;
      }
      c.token = i + 1 < c.nets.length ? String(i + 1) : '';
      c.phase = c.token ? 'pages' : 'sweep';
      return c;
    },

    // One GAdmin users page per chunk, joined by email with IIQ user records
    // (student number or staff ID, grade, school). IIQ is read whole for each
    // page (1000 users per call): no cross-chunk state, a few calls a night.
    people: function (c) {
      var page = Services.gadmin().listUsers({ maxResults: 500, pageToken: c.token || undefined });
      var iiq = Copies.iiqByEmail();
      var recs = (page.users || []).map(function (u) { return Copies.personRow(u, iiq[String(u.primaryEmail).toLowerCase()]); });
      // People's last column is Refreshed, not Copied: the stamp upsert writes (rec.copied) had nowhere to go, so the
      // column was blank after every run. markFormer needs it: a row not refreshed by the run was not seen.
      recs.forEach(function (r) { r.refreshed = c.stamp; });
      Store.withLock(function () { Store.upsert('People', 'email', recs, c.stamp); });
      c.rows += recs.length;
      c.token = page.nextPageToken || '';
      c.phase = c.token ? 'pages' : 'done';
      if (!c.token) Copies.markFormer(c);
      if (!c.token) { // the last page: IIQ students with no Google account
        var known = Views.byKey(Store.read('People'), 'email');
        var only = Object.keys(iiq).filter(function (e) {
          var u = iiq[e];
          return !known[e] && u.IsActive !== false && !u.IsDeleted && /student/i.test(u.RoleName || '');
        }).map(function (e) {
          var u = iiq[e];
          return { email: e, firstName: u.FirstName || '', lastName: u.LastName || '', school: Copies.SCHOOL_OF[String(u.LocationName || '').toLowerCase()] || '', grade: u.Grade || '' };
        });
        Store.withLock(function () {
          Store.upsert('IIQ_Only', 'email', only, c.stamp);
          Store.deleteWhere('IIQ_Only', function (r) { return r.copied !== c.stamp; });
        });
      }
      return c;
    }
  },

  // The most of the People tab one night may move to Former_People. Turnover is a few a night, a
  // graduating class a few dozen; a read that "lost" a quarter of everyone was a bad read.
  FORMER_MAX_SHARE: 0.25,

  // After a whole People run (T48): a person already in People whom this run did not see has left
  // the user list. Their row moves to Former_People (the first removal date is kept; an existing
  // Former row is never duplicated or changed) and leaves People, in one write. Guard: only a run
  // that finished (it only gets here after the last page, and a failed chunk never does), saw
  // somebody, and would remove at most FORMER_MAX_SHARE of the people there: otherwise nothing
  // moves and the copy's status says why. A bad read must never make everyone "former".
  markFormer: function (c) {
    var all = Store.read('People');
    var gone = all.filter(function (p) { return p.refreshed !== c.stamp; });
    var note = '';
    if (gone.length) {
      if (!c.rows) note = 'The user list came back empty, so nobody was marked as former.';
      else if (gone.length > all.length * Copies.FORMER_MAX_SHARE) {
        note = gone.length + ' of ' + all.length + ' people were missing from the user list, which looks like a partial read, so nobody was marked as former. They stay in People until a night when fewer are missing.';
      }
    }
    var moved = 0;
    if (gone.length && !note) {
      var have = Views.byKey(Store.read('Former_People'), 'email');
      var day = c.stamp.slice(0, 10);
      var tx = Store.tx('nightly copy', 'People copy');
      gone.forEach(function (p) {
        if (!have[p.email]) tx.append('Former_People', { email: p.email, firstName: p.firstName, lastName: p.lastName, role: p.role, school: p.school, grade: p.grade, removed: day });
        tx.del('People', p._row);
        moved++;
      });
      Store.withLock(function () { Store.commit(tx); });
    }
    Copies.record('people', { former: moved, formerSkipped: note });
    if (note) Debug.write('warn', 'copies', note);
  },

  // One record per serial; a serial read twice in a run (this page or an
  // earlier one) is counted in Dupes and the last record read is kept.
  markDupes: function (tab, recs, stamp) {
    var prev = Views.byKey(Store.read(tab), 'serial'), at = {}, out = [];
    recs.forEach(function (r) {
      var p = prev[r.serial];
      var n = at[r.serial] ? at[r.serial].n + 1 : p && p.copied === stamp ? (Number(p.dupes) || 1) + 1 : 1;
      r.dupes = n > 1 ? String(n) : '';
      if (at[r.serial]) out[at[r.serial].i] = r; else { at[r.serial] = { i: out.length }; out.push(r); }
      at[r.serial].n = n;
    });
    return out;
  },

  // PDQ's first last user is an account on the device itself ("NHS-CAFE-01\\cafe"), not the domain.
  isLocalUser: function (users, hostname) {
    var first = String(users || '').split(',')[0].trim();
    var dom = first.indexOf('\\') >= 0 ? first.split('\\')[0] : '';
    return !!dom && (dom === '.' || dom.toUpperCase() === String(hostname || '').toUpperCase());
  },

  // Meraki times are epoch seconds on some endpoints and ISO text on others.
  when: function (t) {
    if (t === null || t === undefined || t === '') return '';
    return typeof t === 'number' || /^\d+$/.test(String(t)) ? new Date(Number(t) * 1000).toISOString() : String(t);
  },

  // Rows the finished run did not touch are gone from the source.
  sweep: function (tab, c) {
    Store.withLock(function () { Store.deleteWhere(tab, function (r) { return r.copied !== c.stamp; }); });
    c.phase = 'done';
    return c;
  },

  iiqByEmail: function () {
    var out = {};
    var token = '';
    do {
      var page = Services.iiqUsers().listUsers({ maxResults: 1000, pageToken: token || undefined });
      (page.users || []).forEach(function (u) { if (u.Email) out[String(u.Email).toLowerCase()] = u; });
      token = page.nextPageToken || '';
    } while (token);
    return out;
  },

  // IIQ location names to the district's school codes.
  SCHOOL_OF: {
    'narragansett elementary school': 'NES', 'narragansett pier school': 'NPS',
    'narragansett high school': 'NHS', 'central office': 'CO', 'out of district': 'OOD'
  },

  personRow: function (u, iiq) {
    var email = String(u.primaryEmail || '').toLowerCase();
    var role = Core.userRole(email);
    var ou = String(u.orgUnitPath || '');
    var transition = /\/Transition$/i.test(ou);
    var grade = '';
    var gradeSource = '';
    if (role === 'student') {
      if (iiq && iiq.Grade !== undefined && iiq.Grade !== '') { grade = String(iiq.Grade); gradeSource = 'IIQ'; }
      else {
        var cy = Core.classYearFromEmail(email);
        var g = cy && Core.gradeFromClassYear(cy, Core.schoolYearEnd(now_().toISOString()));
        if (g) { grade = g; gradeSource = 'guessed'; }
      }
    }
    var school = '';
    var schoolSource = '';
    if (iiq && iiq.LocationName) { school = Copies.SCHOOL_OF[String(iiq.LocationName).toLowerCase()] || ''; schoolSource = school ? 'IIQ' : ''; }
    if (!school) {
      var top = ou.split('/')[1] || '';
      school = { 'Central Office': 'CO', NES: 'NES', NPS: 'NPS', NHS: 'NHS', OOD: 'OOD' }[top] || '';
      schoolSource = school ? 'GAdmin OU' : '';
    }
    var ext = (u.externalIds || []).filter(function (x) { return x.value; })[0];
    return {
      email: email, firstName: (u.name && u.name.givenName) || '', lastName: (u.name && u.name.familyName) || '',
      role: role, secondId: (iiq && iiq.SchoolIdNumber) || (ext && ext.value) || '',
      grade: grade, gradeSource: gradeSource, school: school, schoolSource: schoolSource,
      transition: transition ? 'yes' : '', suspended: u.suspended ? 'yes' : '', orgUnit: ou,
      lastLogin: u.lastLoginTime && !/^1970/.test(u.lastLoginTime) ? String(u.lastLoginTime) : '', inIiq: iiq ? 'yes' : ''
    };
  },

  USAGE_DAYS: 45,

  // GAdmin keeps no per-day user (research/usage-evidence.md): only recent
  // users, newest first, and active time per day. So each night the device's
  // latest active day (30 minutes or more) goes to its latest user, once:
  // a day already recorded keeps what the first night after it saw.
  recordUsage: function (devices) {
    var have = {};
    Store.read('Usage').forEach(function (r) { have[r.key] = true; });
    var adds = [];
    devices.forEach(function (d) {
      var days = (d.activeTimeRanges || []).filter(function (r) { return Number(r.activeTime) >= 30 * 60 * 1000; });
      var last = days[days.length - 1];
      var user = d.recentUsers && d.recentUsers[0] && d.recentUsers[0].email;
      var serial = String(d.serialNumber || '').toUpperCase();
      if (!last || !user || !serial || have[serial + ' ' + last.date]) return;
      adds.push({ tab: 'Usage', record: { key: serial + ' ' + last.date, serial: serial, date: last.date, user: String(user).toLowerCase(),
        minutes: String(Math.round(Number(last.activeTime) / 60000)) } });
    });
    if (adds.length) Store.commit({ appends: adds });
  },

  gadminRow: function (d) {
    var days = (d.activeTimeRanges || []).filter(function (r) { return Number(r.activeTime) >= 30 * 60 * 1000; });
    var net = (d.lastKnownNetwork || [])[0] || {};
    var mac = function (m) { return String(m || '').toLowerCase().replace(/[^0-9a-f]/g, '').replace(/(..)(?=.)/g, '$1:'); };
    return {
      serial: String(d.serialNumber || '').toUpperCase(), deviceId: d.deviceId || '', model: d.model || '',
      orgUnit: d.orgUnitPath || '', status: d.status || '', annotatedUser: d.annotatedUser || '',
      annotatedLocation: d.annotatedLocation || '', assetId: d.annotatedAssetId || '', notes: d.notes || '',
      lastSync: d.lastSync || '', latestUser: (d.recentUsers && d.recentUsers[0] && d.recentUsers[0].email) || '',
      activeDays: String(days.length), lastActive: days.length ? days[days.length - 1].date : '',
      wifiMac: mac(d.macAddress), ethernetMac: mac(d.ethernetMacAddress), lastIp: net.ipAddress || '',
      wanIp: net.wanIpAddress || '', autoUpdate: String(d.autoUpdateThrough || '').slice(0, 10)
    };
  }
};

// Jobs.handler() finds Copies.chunk for every "copy-" job (files load in any
// order in Apps Script, so nothing here touches Jobs at load time).
