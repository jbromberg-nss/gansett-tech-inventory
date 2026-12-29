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
// A copy never lets a bad answer replace a good copy (round 3, APIs review, major 5). When the outside system answers with nothing, or
// with more than one quarter fewer rows than the copy has (a role that covers less than it did, a partial list), the run does not delete
// or move anything: the copy keeps what it has, its state is "held", Status says so, the alert address gets a mail, and an admin may
// accept the smaller answer with one click (Status -> "Accept the smaller answer": the copy runs again and takes what it reads).
//
// Status (T37): COPY:<name> in Script Properties holds the last good copy, the
// state (ok, failed, held, running), the row count and an identity-free error or held text.

var Copies = {
  NAMES: ['gadminDevices', 'pdqDevices', 'people', 'merakiLoaners'],
  LABELS: { gadminDevices: 'Google Admin devices', pdqDevices: 'PDQ devices', people: 'Users (Google Admin and IIQ)', merakiLoaners: 'Meraki (loaners and equipment)' },
  // How old a good copy may be before Status calls it stale (T37 thresholds are
  // still open: one day, plus the weekend for PDQ).
  STALE_HOURS: { gadminDevices: 26, pdqDevices: 74, people: 26, merakiLoaners: 26 },

  status: function (name) {
    var raw = Settings.get('COPY:' + name);
    var s = raw ? JSON.parse(raw) : { lastGood: '', state: 'never', rows: 0 };
    var job = Jobs.load('copy-' + name);
    if (Jobs.live(job)) s.state = 'running'; // a job killed mid-chunk and silent for 10 minutes is not running
    s.name = name;
    s.label = Copies.LABELS[name];
    var age = s.lastGood ? (now_().getTime() - Date.parse(s.lastGood)) / 3600000 : null;
    s.stale = age === null || age > Copies.STALE_HOURS[name];
    return s;
  },

  // The stored status, not Copies.status: that one shows "running" while the job is live, and what is written back must never be that.
  // (A failed or held copy mailed its alert, which saved the status again, from inside the job that was still live: Status then showed
  // "Running…" for ever.)
  record: function (name, fields) {
    var raw = Settings.get('COPY:' + name);
    var s = raw ? JSON.parse(raw) : { lastGood: '', state: 'never', rows: 0 };
    Object.keys(fields).forEach(function (k) { s[k] = fields[k]; });
    Settings.set('COPY:' + name, JSON.stringify(s));
  },

  // T37, rule 72: a failed copy emails the District setting "Alert email addresses" (one or two district addresses), at most once a
  // day per copy. Blank setting: no email. The text holds the scrubbed error, the copy's name and the time of the last good copy,
  // nothing about students or staff. The mail goes through the Services interface (Services.mail), so a test copy only records it.
  // A copy that was held back (`held`: the text of why) mails the same way, in its own words: it kept its old data.
  alert: function (name, error, held) {
    var to = Copies.alertTo();
    if (!to.length) return false;
    var s = Copies.status(name), today = today_();
    if (s.alertedOn === today) return false;
    try {
      Services.mail().send(held ? {
        to: to, subject: '\u2019Gansett Tech Inventory: the ' + s.label + ' copy kept its old data',
        body: 'The nightly copy "' + s.label + '" read a smaller answer than it should have at ' + now_().toISOString() + ':\n\n' + Core.scrub(error) + '\n\n' +
          'Nothing was deleted or moved: the copy keeps the data it had. Last good copy: ' + (s.lastGood || 'never') + '.\n' +
          'If the smaller answer is right (a school closed, a role was narrowed on purpose), Management \u2192 Status has an "Accept the smaller answer" button. ' +
          'If it is not, fix the cause (the tool account\u2019s role, a key) and press "Run now".\n\nYou get this because your address is in the District setting "Alert email addresses".'
      } : { to: to, subject: '\u2019Gansett Tech Inventory: the ' + s.label + ' copy failed',
        body: 'The nightly copy "' + s.label + '" failed at ' + now_().toISOString() + ':\n\n' + Core.scrub(error) + '\n\n' +
          'Last good copy: ' + (s.lastGood || 'never') + '. Until a run works, Audit and the device pages use that copy.\n' +
          'Management \u2192 Status has a "Try again now" button.\n\nYou get this because your address is in the District setting "Alert email addresses".' });
      Copies.record(name, { alertedOn: today });
      return true;
    } catch (e) {
      Debug.write('warn', 'copies', 'alert email failed: ' + Core.scrub(e && e.message));
      return false;
    }
  },

  alertTo: function () { return GAdminQueue.alertTo(); },

  // accept: an admin took the smaller answer (Status -> "Accept the smaller answer"): this run does not hold back for its size.
  start: function (name, accept) {
    if (Copies.NAMES.indexOf(name) < 0) throw Debug.userError('No such copy.');
    var fill = Schools.refusal();
    if (fill) throw Debug.userError(fill);
    return Jobs.start('copy-' + name, accept ? { name: name, accept: true } : { name: name });
  },

  // Any technician's "Refresh the user list" (ADR-0005 rule 61): starts the users copy, which only reads Google Admin and IIQ and
  // writes People (rule 3). Already running: says so. Management's Run now stays admin-only.
  refreshUsers: function () {
    var s = Copies.status('people');
    if (s.state === 'running') return { ok: true, running: true, message: 'The user list is already refreshing.', lastGood: s.lastGood };
    try {
      Copies.start('people');
    } catch (e) {
      // Another press (or the nightly copy) started it between the check above and this start: that is "already refreshing", not an error.
      if (e && e.alreadyRunning) return { ok: true, running: true, message: 'The user list is already refreshing.', lastGood: s.lastGood };
      throw e;
    }
    return { ok: true, running: true, message: 'Refreshing the user list from Google Admin and IIQ. It takes a few minutes.', lastGood: s.lastGood };
  },

  // @return {{running: boolean, lastGood: string, failed: boolean}} the users copy, for the page that waits on a refresh
  usersStatus: function () {
    var s = Copies.status('people');
    return { running: s.state === 'running', lastGood: s.lastGood || '', failed: s.state === 'failed', held: s.state === 'held' ? s.held || 'The user list came back smaller than it should.' : '' };
  },

  startAll: function () {
    Copies.NAMES.forEach(function (n) {
      try { Copies.start(n); } catch (e) { Debug.write('warn', 'copies', 'could not start ' + n + ': ' + (e && e.message)); }
    });
  },

  // One chunk of a copy. state.cursor: { phase, token, stamp, rows }.
  chunk: function (state) {
    var name = state.params.name;
    var c = state.cursor || { phase: 'first', token: '', stamp: now_().toISOString(), rows: 0, run: Utilities.getUuid(), accept: !!state.params.accept };
    try {
      c = Copies.steps[name](c);
    } catch (e) {
      // A chunk that met a server error, no answer or a rate limit is tried again on the next run of the job, twice, before the copy
      // is called failed: the real layer has already retried the read itself, and one bad minute at Google must not cost a night.
      // Every step reads before it writes, so a chunk may be run again.
      if (Copies.transient_(e) && (c.retries || 0) < Copies.RETRIES) {
        c.retries = (c.retries || 0) + 1;
        Debug.write('warn', 'copies', name + ' chunk met ' + Core.scrub(e && e.message) + ': trying it again (' + c.retries + ' of ' + Copies.RETRIES + ')');
        state.cursor = c;
        state.pause = true;
        return state;
      }
      var err = Core.scrub(e && e.message);
      Copies.record(name, { state: 'failed', error: err, failedAt: now_().toISOString() });
      Copies.alert(name, err);
      throw e;
    }
    c.retries = 0;
    state.cursor = c;
    if (c.hold) {
      // A smaller answer than the copy has: nothing was deleted or moved. lastGood and rows stay what they were.
      state.done = true;
      Copies.record(name, { state: 'held', held: c.hold, heldAt: now_().toISOString(), error: '' });
      Debug.write('warn', 'copies', name + ' held back: ' + c.hold);
      Copies.alert(name, c.hold, true);
    } else if (c.phase === 'done') {
      state.done = true;
      var fields = { state: 'ok', lastGood: c.stamp, rows: c.rows, error: '', held: '' };
      if (c.iiqRows !== undefined) fields.iiqRows = c.iiqRows;
      if (c.note !== undefined) fields.note = c.note;
      if (c.ouProblems !== undefined) fields.ouProblems = c.ouProblems;
      Copies.record(name, fields);
    }
    return state;
  },

  RETRIES: 2,

  // A service error that may pass: no answer, a server error (5xx), or a rate limit left after the layer's own waits.
  transient_: function (e) {
    var st = e && e.status;
    return !!(e && e.system && typeof st === 'number' && (st === 0 || st >= 500 || st === 429 || (st === 403 && /RateLimit|quotaExceeded|RESOURCE_EXHAUSTED/.test(e.reason || ''))) && e.reason !== 'quota');
  },

  steps: {
    gadminDevices: function (c) {
      if (c.phase === 'sweep') {
        var cutoff = addDays_(today_(), -Copies.USAGE_DAYS);
        Store.withLock(function () { Store.deleteWhere('Usage', function (r) { return r.date < cutoff; }); });
        // Nothing the run did not see is deleted when Google Admin answered with nothing or far fewer than the copy holds.
        var why = Copies.sweepHold_('GAdmin_Copy', c, 'Chromebooks', 'Google Admin') || Copies.sweepHold_('OU_Copy', c, 'organizational units', 'Google Admin');
        if (why) { c.hold = why; c.phase = 'done'; return c; }
        Store.withLock(function () { Store.deleteWhere('OU_Copy', function (r) { return r.copied !== c.stamp; }); });
        c = Copies.sweep('GAdmin_Copy', c);
        return c;
      }
      if (!c.ous) { // the org units once a run, with the first page
        var ous = (Services.gadmin().listOrgUnits({ orgUnitPath: '/', type: 'all' }).organizationUnits || []).map(function (o) { return { path: o.orgUnitPath }; });
        Store.withLock(function () { Store.upsert('OU_Copy', 'path', ous, c.stamp); });
        c.ous = true;
        // Review 4, M3: every OU the Schools tab names is held against the list just read (Status and Audit show the answer; Schools.checkOus).
        c.ouProblems = Schools.checkOus(Schools.get().source === 'tab' ? Schools.list() : [], ous.map(function (o) { return o.path; })).length;
        if (c.ouProblems) Debug.write('warn', 'copies', c.ouProblems + ' OU' + (c.ouProblems === 1 ? '' : 's') + ' named in the Schools tab ' + (c.ouProblems === 1 ? 'is' : 'are') + ' not in Google Admin\u2019s OU list: Status and Audit say which');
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
      if (c.phase === 'sweep') {
        var why = Copies.sweepHold_('PDQ_Copy', c, 'devices', 'PDQ');
        if (why) { c.hold = why; c.phase = 'done'; return c; }
        return Copies.sweep('PDQ_Copy', c);
      }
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
      if (!c.ready) { Copies.merakiReady(); c.ready = true; } // a wrong organization or key must fail the copy, not blank every last-seen time
      var g = Views.byKey(Store.read('GAdmin_Copy'), 'serial'), w = Views.byKey(Store.read('PDQ_Copy'), 'serial');
      var devs = Views.byKey(Store.read('Devices'), 'serial');
      // Also disabled devices and deleted lost ones, whatever the lost reason (rule 59; register: "online again").
      var lost = Views.byKey(Store.read('Deleted_Devices').filter(function (a) { return Actions.lostWatch(a.reason) && !devs[a.serial]; }), 'serial');
      var list = Object.keys(devs).filter(function (s) { return Audit.stayLoaner(devs[s]) || devs[s].mac || (g[s] && g[s].status === 'DISABLED'); })
        .concat(Object.keys(lost)).sort();
      var start = Number(c.token || 0);
      var seen = list.slice(start, start + 40).map(function (serial) {
        var macs = [g[serial] && g[serial].wifiMac, g[serial] && g[serial].ethernetMac, w[serial] && w[serial].mac, (devs[serial] || lost[serial]).mac].filter(function (m, i, a) { return m && a.indexOf(m) === i; });
        var best = null;
        macs.forEach(function (mac) {
          var r = Services.meraki().searchClient(mac);
          ((r && r.records) || []).forEach(function (q) { if (!best || Number(q.lastSeen) > Number(best.lastSeen)) best = q; });
        });
        return { serial: serial, macs: macs, best: best };
      });
      // clients/search gives the access point's MAC; its name is one more lookup for the whole chunk (Copies.apNames).
      var apNames = {};
      try { apNames = Copies.apNames(seen.filter(function (x) { return x.best && !x.best.recentDeviceName; }).map(function (x) { return x.best.recentDeviceMac; })); }
      catch (e) { Debug.write('warn', 'copies', 'Meraki access point names were not read: ' + Core.scrub(e && e.message)); }
      var recs = seen.map(function (x) {
        var best = x.best;
        return { serial: x.serial, mac: x.macs[0] || '', lastSeen: best ? new Date(Number(best.lastSeen) * 1000).toISOString() : '',
          network: best && best.network ? best.network.name : '', ap: best ? best.recentDeviceName || apNames[Copies.macKey_(best.recentDeviceMac)] || '' : '', ssid: best ? best.ssid || '' : '' };
      });
      Store.withLock(function () { Store.upsert('Meraki_Copy', 'serial', recs, c.stamp); });
      c.rows += recs.length;
      c.token = start + 40 < list.length ? String(start + 40) : '';
      c.phase = c.token ? 'pages' : 'sweep';
      return c;
    },

    // One GAdmin users page per chunk, joined by email with IIQ user records
    // (student number or staff ID, grade, school). IIQ is read whole (1000 users per
    // call) once for each tick that works the run (Copies.iiqByEmail), no state kept between ticks.
    people: function (c) {
      var iiq = Copies.iiqByEmail(c.run);
      if (c.phase === 'first') {
        // IIQ is read whole before anything is written. An answer of nothing, or far fewer people than the last run read, would
        // make every person look as if IIQ had never known them (grade, school and number replaced by guesses): hold the old list.
        c.iiqRows = Object.keys(iiq).length;
        var why = Copies.iiqHold_(c);
        if (why) { c.hold = why; c.phase = 'done'; return c; }
        c.note = Copies.iiqNote_(iiq);
      }
      var page = Services.gadmin().listUsers({ maxResults: 500, pageToken: c.token || undefined });
      var recs = (page.users || []).map(function (u) { return Copies.personRow(u, iiq[String(u.primaryEmail).toLowerCase()]); });
      // People's last column is Refreshed, not Copied: the stamp upsert writes (rec.copied) had nowhere to go, so the
      // column was blank after every run. markFormer needs it: a row not refreshed by the run was not seen.
      recs.forEach(function (r) { r.refreshed = c.stamp; });
      Store.withLock(function () { Store.upsert('People', 'email', recs, c.stamp); });
      c.rows += recs.length;
      c.token = page.nextPageToken || '';
      c.phase = c.token ? 'pages' : 'done';
      if (!c.token) { var held = Copies.markFormer(c); if (held) c.hold = held; }
      if (!c.token) { // T85: the first whole run seeds the OOD flag from IIQ's out-of-district school, once, and says what it did
        var seeded = Flags.seedFromIiq(c.stamp);
        if (seeded) Copies.record('people', { flagSeed: seeded });
      }
      if (!c.token) { // the last page: IIQ students with no Google account
        var known = Views.byKey(Store.read('People'), 'email');
        var only = Object.keys(iiq).filter(function (e) {
          var u = iiq[e];
          return !known[e] && u.IsActive !== false && !u.IsDeleted && /student/i.test(u.RoleName || '');
        }).map(function (e) {
          var u = iiq[e];
          return { email: e, firstName: u.FirstName || '', lastName: u.LastName || '', school: Core.schoolOfIiq(u.LocationName), grade: u.Grade || '' };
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
  // The most of a copy one night's answer may lose (rows it did not see) before the run holds back instead of deleting them.
  HOLD_SHARE: 0.25,

  // After a whole People run (T48): a person already in People whom this run did not see has left
  // the user list. Their row moves to Former_People (the first removal date is kept; an existing
  // Former row is never duplicated or changed) and leaves People, in one write. Guard: only a run
  // that finished (it only gets here after the last page, and a failed chunk never does), saw
  // somebody, and would remove at most FORMER_MAX_SHARE of the people there: otherwise nothing
  // moves and the copy is held (its status says why; an admin's "accept the smaller answer" run, c.accept, skips the guard).
  // A bad read must never make everyone "former". @return {string} why nothing moved, '' when the run was not held
  markFormer: function (c) {
    // People is read inside the lock that commits the deletes, by sheet row number: a read taken before the lock could be a row
    // out of date by then (a second People copy, an admin's Remove manual user), and the deletes would hit other, current people
    // (round 2 architecture review M5). Every other delete by row reads inside its lock too.
    var out = Store.withLock(function () {
      // A manual user (T85, rule 96) is in no Google or IIQ list, so a run never "sees" them and never "loses" them: they are
      // left out of the people this reads, so they neither move to Former_People nor count toward the one-quarter guard.
      var all = Store.read('People').filter(function (p) { return !Core.isManual(p); });
      var gone = all.filter(function (p) { return p.refreshed !== c.stamp; });
      var note = '';
      if (!c.accept) {
        if (!c.rows) note = 'Google Admin\u2019s user list came back empty, so nobody was marked as former. Accepting it marks all ' + all.length + ' people former.';
        else if (gone.length > all.length * Copies.FORMER_MAX_SHARE) {
          // The same accounts are gone every night after a clean-up in Google, so this does not lift by itself: an admin accepts it
          // (Status), and then these accounts, and anyone else gone by then, become former at once.
          note = gone.length + ' accounts are gone from Google Admin\u2019s user list (' + all.length + ' people in the copy), more than a quarter, so nobody was marked as former. ' +
            'If they really are gone (a clean-up of old accounts), accept it: they move to Former_People. Until then they stay in People.';
        }
      }
      var moved = 0;
      if (gone.length && !note) {
        var have = Views.byKey(Store.read('Former_People'), 'email');
        var day = localDay_(c.stamp); // the district's day, not the UTC one (a copy at 8:30 pm is still today)
        var tx = Store.tx('nightly copy', 'People copy');
        gone.forEach(function (p) {
          if (!have[p.email]) tx.append('Former_People', { email: p.email, firstName: p.firstName, lastName: p.lastName, role: p.role, school: p.school, grade: p.grade, removed: day, secondId: p.secondId, googleId: p.googleId });
          tx.del('People', p._row);
          moved++;
        });
        Store.commit(tx);
      }
      return { moved: moved, note: note };
    });
    Copies.record('people', { former: out.moved, formerSkipped: out.note });
    if (out.note) Debug.write('warn', 'copies', out.note);
    return out.note;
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

  // Why the sweep of `tab` must not run, '' when it may: the run saw no row at all (the source answered with nothing), or the rows it did
  // not see are more than HOLD_SHARE of the rows the copy has. noun: what the rows are; from: the system they come from.
  sweepHold_: function (tab, c, noun, from) {
    if (c.accept) return '';
    var rows = Store.read(tab);
    var seen = rows.filter(function (r) { return r.copied === c.stamp; }).length;
    var gone = rows.length - seen;
    if (!seen) return from + ' answered with no ' + noun + (rows.length ? ', and the copy holds ' + rows.length : '') + '. Nothing was deleted: the old copy was kept.';
    if (gone > rows.length * Copies.HOLD_SHARE) {
      return from + ' answered with ' + seen + ' ' + noun + ' and the copy holds ' + rows.length + ': ' + gone + ' fewer, more than a quarter. Nothing was deleted: the old copy was kept.';
    }
    return '';
  },

  // IIQ read for the people copy: held when it answered with no user, or with more than a quarter fewer than the last good run read.
  iiqHold_: function (c) {
    if (c.accept) return '';
    var prev = Number(Copies.status('people').iiqRows) || 0;
    if (!c.iiqRows) return 'IIQ answered with no users' + (prev ? ', and the last good copy read ' + prev : '') + '. ' + (Copies.iiqOdd_ ? Copies.iiqOdd_ + ' ' : '') + 'The user list was not changed: the old copy was kept.';
    if (prev && c.iiqRows < prev * (1 - Copies.HOLD_SHARE)) {
      return 'IIQ answered with ' + c.iiqRows + ' users and the last good copy read ' + prev + ': more than a quarter fewer. The user list was not changed: the old copy was kept.';
    }
    return '';
  },

  // What IIQ's records do not carry, said plainly on Status (IIQ's reference could not be read, so the shape is checked on every run):
  // grades are IIQ's only when its student records hold a Grade.
  iiqNote_: function (iiq) {
    var all = Object.keys(iiq).map(function (e) { return iiq[e]; });
    var students = all.filter(function (u) { return /student/i.test(u.RoleName || ''); });
    var said = [];
    if (students.length && !students.some(function (u) { return u.Grade !== undefined && u.Grade !== ''; })) {
      said.push('IIQ\u2019s user records carry no Grade for any of its ' + students.length + ' students, so their grades are guessed from the class year in the email.');
    }
    if (all.length && !all.some(function (u) { return u.IsActive !== undefined || u.IsDeleted !== undefined; })) {
      said.push('IIQ\u2019s user records carry neither IsActive nor IsDeleted, so students IIQ no longer serves may show under "IIQ only".');
    }
    return said.join(' ');
  },

  macKey_: function (mac) { return String(mac || '').toLowerCase(); },

  // The names of Meraki access points, by MAC. clients/search names the MAC of the access point a client last used (recentDeviceMac) and,
  // in Meraki's documentation, not its name (a tool may read an undocumented recentDeviceName that is sometimes there: it is used when it
  // is). The name is one more call, devices?macs[]= (40 MACs a call, the real layer splits them), and is kept in the script cache
  // for the longest time the cache allows (6 hours), so a device page that opens a hundred times asks Meraki once.
  // @param {string[]} macs @return {Object} { mac (lower case): name or '' }; throws when Meraki cannot be asked (the caller shows no name)
  apNames: function (macs) {
    var cache = CacheService.getScriptCache(), out = {}, ask = [];
    [].concat(macs || []).forEach(function (m) {
      var k = Copies.macKey_(m);
      if (!k || out[k] !== undefined || ask.indexOf(k) >= 0) return;
      var hit = cache.get('ap:' + k);
      if (hit !== null && hit !== undefined) out[k] = hit; else ask.push(k);
    });
    if (ask.length) {
      var named = {};
      [].concat(Services.meraki().getDevicesByMac(ask) || []).forEach(function (d) { if (d && d.mac) named[Copies.macKey_(d.mac)] = String(d.name || ''); });
      ask.forEach(function (k) { out[k] = named[k] || ''; cache.put('ap:' + k, out[k], 21600); });
    }
    return out;
  },

  // Meraki's own words for a wrong organization ID or a key with no access are a 404, the same as for a MAC it never saw. So each
  // Meraki copy, and Test connections, first asks for the organization's networks: that answer must be a list with a network in it.
  // @return {number} the number of networks; throws (the copy fails, with the reason) when the organization or key is wrong
  merakiReady: function () {
    var nets = Services.meraki().listNetworks() || [];
    if (!nets.length) throw Services.error('Meraki', 200, 'noNetworks', 'Meraki lists no network for this organization: check MERAKI_ORG_ID and that the key may read it.');
    return nets.length;
  },

  // Rows the finished run did not touch are gone from the source.
  sweep: function (tab, c) {
    Store.withLock(function () { Store.deleteWhere(tab, function (r) { return r.copied !== c.stamp; }); });
    c.phase = 'done';
    return c;
  },

  // The IIQ users of this run, kept for the rest of this execution: a tick works several chunks of one run, and each used to read all of IIQ
  // again for its page of Google users (a dozen reads of everyone a night). A new run, or the next tick (a new execution), reads afresh.
  iiqMemo_: null,
  iiqOdd_: '',

  // run: the run's id (its cursor holds it); without one, nothing is kept.
  iiqByEmail: function (run) {
    if (run && Copies.iiqMemo_ && Copies.iiqMemo_.run === run) return Copies.iiqMemo_.map;
    var out = {};
    var token = '';
    Copies.iiqOdd_ = '';
    do {
      var page = Services.iiqUsers().listUserRecords({ maxResults: 1000, pageToken: token || undefined });
      if (page.odd) Copies.iiqOdd_ = page.odd; // an answer that was no user list: said when nothing else is read
      (page.users || []).forEach(function (u) { if (u.Email) out[String(u.Email).toLowerCase()] = u; });
      token = page.nextPageToken || '';
    } while (token);
    if (run) Copies.iiqMemo_ = { run: run, map: out };
    return out;
  },

  personRow: function (u, iiq) {
    var email = String(u.primaryEmail || '').toLowerCase();
    var ou = String(u.orgUnitPath || '');
    var role = Core.roleOf(email, ou, District.get().values.staffOuWords, Core.getSchools()); // rule 63: the OU decides, the email's ending only when the OU says nothing
    var transition = Core.transitionKid(ou); // a school's Transition OU (Management → Schools); an OU named Transition while none is set
    var grade = '';
    var gradeSource = '';
    if (role === 'student') {
      if (iiq && iiq.Grade !== undefined && iiq.Grade !== '') { grade = String(iiq.Grade); gradeSource = 'IIQ'; }
      else {
        var cy = Core.classYearFromEmail(email);
        var g = cy && Core.gradeFromClassYear(cy, Core.schoolYearEnd(today_()));
        if (g) { grade = g; gradeSource = 'guessed'; }
      }
    }
    var school = '';
    var schoolSource = '';
    // IIQ's location name is one school's (Management → Schools); when it is none, the OU's top level names the school.
    if (iiq && iiq.LocationName) { school = Core.schoolOfIiq(iiq.LocationName); schoolSource = school ? 'IIQ' : ''; }
    if (!school) {
      school = Core.schoolOfOu(ou);
      schoolSource = school ? 'GAdmin OU' : '';
    }
    var ext = (u.externalIds || []).filter(function (x) { return x.value; })[0];
    return {
      email: email, firstName: (u.name && u.name.givenName) || '', lastName: (u.name && u.name.familyName) || '',
      role: role, secondId: (iiq && iiq.SchoolIdNumber) || (ext && ext.value) || '',
      grade: grade, gradeSource: gradeSource, school: school, schoolSource: schoolSource,
      transition: transition ? 'yes' : '', suspended: u.suspended ? 'yes' : '', orgUnit: ou,
      lastLogin: u.lastLoginTime && !/^1970/.test(u.lastLoginTime) ? String(u.lastLoginTime) : '', inIiq: iiq ? 'yes' : '', googleId: String(u.id || '')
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
