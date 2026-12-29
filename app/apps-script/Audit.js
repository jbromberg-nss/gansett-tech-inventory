// Audit, first slice (T13): findings worked out live from the master record,
// the user list and the nightly GAdmin copy, each with the fixes a tech can
// accept. Nothing here writes; a fix runs an ordinary Search action (or
// resync, which writes the record's values to GAdmin), so it is one
// transaction in the Log with the usual undo.
//
// Swaps and the wrong-device finding read the Usage tab, which the nightly
// GAdmin copy fills one day at a time, so they start finding things a few
// school days after the copies start.
//
// Not in this slice: PDQ and Meraki checks, the register's other "Include"
// checks, and per-user exceptions.

var Audit = {
  // The Log columns the checks that look back through it use (T45).
  LOG_COLS: ['when', 'action', 'serial', 'system', 'field', 'new', 'result'],
  // level: fix | check | info (T09 round 34); n: the check's threshold, if any.
  CHECKS: [
    // Rule 85: one class year with an OU under two schools at once, outside the quiet window; first in the list, since it explains the
    // per-device "class year is at two schools" Checks below it.
    { id: 'classYearTwoSchools', icon: 'Y2', label: 'Class year in two schools', level: 'fix' },
    { id: 'leaver', icon: '@', label: 'Assigned to a suspended account', level: 'fix' },
    { id: 'ou', icon: 'OU', label: 'Wrong OU for its class year or role', level: 'fix' },
    { id: 'annotated', icon: '≠', label: 'GAdmin names a different user', level: 'check' },
    { id: 'annotate', icon: 'W', label: 'Annotated fields never written by the tool (one list per school)', level: 'fix' },
    { id: 'behind', icon: '↻', label: 'Google Admin is behind the record or the person', level: 'fix' },
    { id: 'outside', icon: '✎', label: 'Changed by hand in Google Admin (location, Asset ID, notes)', level: 'check' },
    { id: 'lost', icon: '⊘→', label: 'Disabled (lost) device; its assigned user uses a spare', level: 'fix' },
    { id: 'dontFit', icon: '≠', label: 'Person and device don’t fit (student with a staff or Windows device, or the reverse)', level: 'check' },
    { id: 'otherSchool', icon: 'S→', label: 'Student’s class belongs to another school than the device', level: 'check' },
    { id: 'batchSchool', icon: 'S⇉', label: 'Many students’ devices belong at another school: one batch finding (N = devices)', level: 'fix', n: 40, nLabel: 'devices' },
    { id: 'unclearSchool', icon: 'S?', label: 'Student’s class year is at two schools or none, so the device’s school is unclear', level: 'check' },
    { id: 'spare', icon: 'SP', label: 'Spare in use', level: 'fix', n: 5, nLabel: 'active days' },
    { id: 'idle', icon: '20', label: 'Assigned device idle', level: 'info', n: 20, nLabel: 'idle and unused weekdays' },
    { id: 'nodevice', icon: '0', label: 'Student has no assigned device', level: 'fix', n: 5, nLabel: 'days signed in' },
    { id: 'several', icon: '2+', label: 'Student has more than one device', level: 'check' },
    { id: 'number', icon: '#', label: 'Number used twice', level: 'fix' },
    { id: 'missing', icon: '+', label: 'In GAdmin, not in the record', level: 'fix' },
    { id: 'deprovisioned', icon: '✕', label: 'Deprovisioned in GAdmin, still in inventory', level: 'fix' },
    { id: 'disabled', icon: '⊘', label: 'Disabled or in an unusual Google Admin status, and nothing replaces it', level: 'check' },
    { id: 'school', icon: 'S', label: 'GAdmin OU is at another school', level: 'check' },
    { id: 'aue', icon: '!', label: 'Past auto update (one list)', level: 'info' },
    { id: 'noAue', icon: '?', label: 'ChromeOS model with no auto update date', level: 'check' },
    { id: 'pdqUser', icon: 'PC', label: 'PDQ: laptop last used by another staff member', level: 'check', n: 5, nLabel: 'weekdays quiet after an assign or unassign' },
    { id: 'pdqMissing', icon: '+W', label: 'In PDQ, not in the record', level: 'fix' },
    // T73, rule 60: a Windows spare may stay in PDQ (quiet Check, hides like any finding); a Chromebook or kiosk spare in PDQ is a Fix.
    { id: 'spareInPdq', icon: 'SW', label: 'Spare in PDQ: deliberate?', level: 'check' },
    { id: 'chromeInPdq', icon: 'SW', label: 'Chromebook or kiosk spare is still in PDQ', level: 'fix' },
    { id: 'incomplete', icon: '∅', label: 'Device missing a school, a role or a required room', level: 'check' },
    { id: 'roomOffList', icon: 'Rm', label: 'Room not on its school’s list of rooms (one list per school)', level: 'check' },
    { id: 'pdqName', icon: 'Aa', label: 'Laptop name names someone else', level: 'check', n: 5, nLabel: 'weekdays quiet after an assign or unassign' },
    { id: 'pdqSchool', icon: 'S', label: 'Laptop name is for another school', level: 'check' },
    { id: 'offnet', icon: '⌂', label: 'Loaner used off the district network (which roles, per school, under Usage checks)', level: 'check', n: 3, nLabel: 'weekdays' },
    { id: 'macUnknown', icon: '?', label: 'Loaner in use but unknown to Meraki', level: 'info' },
    { id: 'netUnseen', icon: 'Wi', label: 'Meraki-only device not seen (idle weekdays)', level: 'info' },
    { id: 'unused', icon: 'Zz', label: 'Device unused (idle weekdays; which roles, per school, under Usage checks)', level: 'info' },
    { id: 'copyOld', icon: '⏱', label: 'Nightly copy failed or out of date', level: 'check' },
    { id: 'schoolOu', icon: 'OU?', label: 'An OU named in Management → Schools is not in Google Admin, differs from one only in capitals or spaces, or sits under another school', level: 'check' },
    { id: 'recordOnly', icon: '−', label: 'In the record, not in Google Admin or PDQ (waits after a device is added or imported)', level: 'check', n: 10, nLabel: 'weekdays to enroll' },
    { id: 'noAccount', icon: '@?', label: 'Assigned to an address with no Google account', level: 'check' },
    // m3, m4: two keys for one person. A person added by hand who now has a Google account; an address renamed in Google Admin (it leaves the
    // user list and a new one arrives). Each offers one fix that moves the devices, flags and hidden exceptions in one transaction with an Undo.
    { id: 'sameAsManual', icon: 'M=', label: 'A person added by hand now has a Google account', level: 'fix' },
    { id: 'renamed', icon: '@→', label: 'An address looks renamed: the same person under a new address', level: 'fix' },
    { id: 'twoLoaners', icon: 'L2', label: 'Student used a library and a repair loaner this week', level: 'check' },
    { id: 'deletedActive', icon: '↺', label: 'Deleted device still active in Google Admin', level: 'check' },
    { id: 'pdqFactory', icon: 'Aa', label: 'Laptop still has its factory name', level: 'check' },
    { id: 'pdqStudent', icon: 'PC', label: 'Staff laptop last used by a student or a local account', level: 'check' },
    { id: 'pdqSerial', icon: 'SN', label: 'PDQ serial looks wrong', level: 'info' },
    { id: 'earlierChange', icon: '?!', label: 'An earlier change may not have reached Google Admin', level: 'check' },
    // ADR-0005 rule 72: a device whose waiting write Google Admin refused three times is parked (nothing retries it by itself).
    { id: 'parked', icon: '||', label: 'Google Admin keeps refusing a waiting write for this device (parked)', level: 'check' },
    { id: 'disabledOnline', icon: '⊘!', label: 'Disabled device is online again', level: 'check' },
    { id: 'lostOnline', icon: 'L!', label: 'Lost (deleted) device is on the network again', level: 'check' },
    { id: 'lastLogin', icon: 'zz', label: 'Has a device but has not signed in to Google', level: 'check', n: 15, nLabel: 'weekdays' },
    { id: 'noIiq', icon: 'IQ', label: 'Student in Google Admin, not in IIQ', level: 'check' },
    { id: 'iiqMissing', icon: 'IQ', label: 'IIQ is missing a grade, school or ID number, or has an ID of the wrong length (one list per school)', level: 'info' },
    { id: 'summer', icon: 'OU✓', label: 'Summer checklist: a step is still not true after summer ends (Management → Rollover)', level: 'check' },
    // Rule 92: step 0 of the summer checklist (the school calendar) was skipped and no calendar covers the coming school year: one finding for the district.
    { id: 'calendarSkipped', icon: 'Cal', label: 'Summer checklist: the school calendar step was skipped (one finding for the district)', level: 'fix' },
    { id: 'dupSerial', icon: '2=', label: 'Two Google Admin or PDQ records share a serial', level: 'check' },
    { id: 'iiqOnly', icon: 'IQ', label: 'In IIQ with no Google account (one list per school)', level: 'check' },
    { id: 'missingNumbers', icon: '#−', label: 'Numbers in a school’s range that no device holds (one list per school and role)', level: 'check' },
    { id: 'retained', icon: 'Rt', label: 'Email class year differs from the OU (retained; nothing wrong)', level: 'info' },
    { id: 'unnumbered', icon: '#?', label: 'Library loaners with no number (one list per school)', level: 'info' },
    { id: 'swap', icon: '⇄', label: 'Two or three students use each other’s devices (swap or triangle swap)', level: 'fix', n: 3, nLabel: 'days of use to count' },
    { id: 'wrong', icon: '→', label: 'Student uses someone else’s device', level: 'check', n: 3, nLabel: 'days of use to count' }
  ],

  // The checks with Management's on/off, level and N applied (AUDIT_FLAGS).
  // saved: the AUDIT_FLAGS map ({ id: { on, level, n } }, only what differs
  // from the defaults); omitted, the saved setting.
  flags: function (saved) {
    if (!saved) {
      try { saved = JSON.parse(Settings.get('AUDIT_FLAGS') || '{}'); } catch (e) { saved = {}; }
    }
    return Audit.CHECKS.map(function (c) {
      var s = saved[c.id] || {};
      return {
        id: c.id, icon: c.icon, label: c.label, nLabel: c.nLabel || '',
        on: s.on === undefined ? !c.off : s.on !== false, level: /^(fix|check|info)$/.test(s.level) ? s.level : c.level,
        n: c.n ? (Number(s.n) > 0 ? Number(s.n) : c.n) : null,
        dflt: { on: !c.off, level: c.level, n: c.n || null }
      };
    });
  },

  // One plain line per check, for the Log and the preview (T14).
  describe: function (f) {
    return (f.on ? 'On' : 'Off') + ', shows as ' + f.level.charAt(0).toUpperCase() + f.level.slice(1) + (f.n ? ', N ' + f.n + ' (' + f.nLabel + ')' : '');
  },

  // The AUDIT_FLAGS map a page list gives, refused whole if anything is
  // nonsense (T14: validation). Checks not in the list keep their current
  // values; only differences from the defaults are stored.
  proposed: function (list) {
    var next = {};
    Audit.flags().forEach(function (f) { next[f.id] = { on: f.on, level: f.level, n: f.n, dflt: f.dflt, label: f.label, nLabel: f.nLabel }; });
    (list || []).forEach(function (f) {
      var o = f && next[f.id];
      if (!o) return;
      if (f.on !== undefined) o.on = f.on !== false;
      if (f.level !== undefined) {
        if (!/^(fix|check|info)$/.test(f.level)) throw Debug.userError(o.label + ': shows as Fix, Check or Info.');
        o.level = f.level;
      }
      if (o.dflt.n && f.n !== undefined && f.n !== null && f.n !== '') {
        var n = Number(f.n);
        if (!(n >= 1 && n <= 365 && Math.round(n) === n)) throw Debug.userError(o.label + ': N must be a whole number from 1 to 365 (' + o.nLabel + ').');
        o.n = n;
      }
    });
    var out = {};
    Object.keys(next).forEach(function (id) {
      var o = next[id], d = o.dflt, x = {};
      if (o.on !== d.on) x.on = o.on;
      if (o.level !== d.level) x.level = o.level;
      if (d.n && o.n !== d.n) x.n = o.n;
      if (Object.keys(x).length) out[id] = x;
    });
    return out;
  },

  changedFlags: function (before, after) {
    var by = Views.byKey(after, 'id');
    return before.filter(function (f) {
      var a = by[f.id];
      return a.on !== f.on || a.level !== f.level || a.n !== f.n;
    }).map(function (f) { return { id: f.id, label: f.label, old: Audit.describe(f), 'new': Audit.describe(by[f.id]) }; });
  },

  // T14: what saving would change, before it is saved: each changed check, and
  // how many findings (not hidden) each check would show, at every school.
  previewFlags: function (list) {
    var cur = Audit.flags();
    var next = Audit.flags(Audit.proposed(list));
    var count = function (a) {
      var o = {};
      a.findings.forEach(function (f) { if (!f.hidden) o[f.check] = (o[f.check] || 0) + 1; });
      return o;
    };
    var before = count(Audit.list('')), after = count(Audit.list('', next));
    var moved = cur.filter(function (f) { return (before[f.id] || 0) !== (after[f.id] || 0); })
      .map(function (f) { return { id: f.id, label: f.label, before: before[f.id] || 0, after: after[f.id] || 0 }; });
    var sum = function (o) { return Object.keys(o).reduce(function (t, k) { return t + o[k]; }, 0); };
    return { changes: Audit.changedFlags(cur, next), moved: moved, total: { before: sum(before), after: sum(after) } };
  },

  // One Log transaction per save, one plain line per changed check (T14).
  saveFlags: function (tech, list) {
    var cur = Audit.flags();
    var out = Audit.proposed(list);
    var changes = Audit.changedFlags(cur, Audit.flags(out));
    if (!changes.length) return Audit.flags();
    var tx = Store.tx(tech.email, 'Audit flags');
    changes.forEach(function (c) { tx.log({ system: 'Setting', field: 'audit flag', old: c.label + ': ' + c.old, 'new': c.label + ': ' + c['new'] }); });
    Store.withLock(function () { Store.commit(tx); Settings.set('AUDIT_FLAGS', JSON.stringify(out)); }); // Log row first (Views.setExports says why)
    return Audit.flags();
  },

  // --- the look-back through the Log -----------------------------------------------------------------------------
  // A fold, row by row in the Log's order, of what the checks that look back need; its state is plain JSON (it is kept in Log_Checkpoint, see
  // LogIndex.js), and each entry holds just the fields the checks read. Folding the rows up to N and then the rows after N gives exactly the
  // state folding all of them gives, because each rule only compares a row with the entry it would replace (the later row wins a tie where the
  // comparison is >=, the earlier where it is >).
  //   lastW          the last GAdmin write of each field the copy keeps (notes too, T73), whatever came of it; `new` only for a refused or
  //                  unknown one, the only ones the earlierChange check reads it for
  //   personChanged  the day a device was last assigned or unassigned (rule 60)
  //   userWrite      the last write of the annotated user, whatever came of it (T73); the check reads its result
  //   addedOn        the last import or add of a device
  //   becameSpare    the day a device last became a spare (rules 37, 42)
  //   undeletedOn    a device brought back by Undelete or Undo of its delete (rule 58)
  //   lastDone       the last GAdmin write of each field that was done (not deprovision), with its day and new value
  //   notesTexts     the device notes texts (before the history) the tool has written to each device, the last six distinct ones, the latest
  //                  last: what a difference in the notes is measured against (changed by hand, or the record's text never arrived)
  foldNew_: function () {
    return { lastW: {}, personChanged: {}, userWrite: {}, addedOn: {}, becameSpare: {}, undeletedOn: {}, lastDone: {}, notesTexts: {} };
  },

  foldRow_: function (st, r) {
    if (r.system === 'GAdmin' && Actions.COPY_FIELD[r.field] && r.serial) {
      var kw = r.serial + ' ' + r.field;
      if (!st.lastW[kw] || r.when >= st.lastW[kw].when) {
        st.lastW[kw] = { serial: r.serial, field: r.field, when: r.when, result: r.result, 'new': r.result === 'refused' || r.result === 'unknown' ? r['new'] : '' };
      }
    }
    if (r.system === 'Record' && r.field === 'person' && r.serial && (!st.personChanged[r.serial] || r.when > st.personChanged[r.serial])) st.personChanged[r.serial] = r.when;
    if (r.system === 'GAdmin' && r.field === 'annotatedUser' && r.serial && (!st.userWrite[r.serial] || r.when >= st.userWrite[r.serial].when)) st.userWrite[r.serial] = { when: r.when, result: r.result };
    if (r.system === 'Record' && (r.action === 'Import' || r.action === 'Add device' || (r.action === 'Import assignments' && r.field === 'inventory')) && (!st.addedOn[r.serial] || r.when > st.addedOn[r.serial].when)) {
      st.addedOn[r.serial] = { when: r.when, action: r.action };
    }
    var undelete = r.system === 'Record' && r.field === 'inventory' && r['new'] === 'in' && /^Undelete$|^Undo .*Delete$/.test(r.action);
    // Rules 37, 42: the day a device last became a spare (Unassign, Change role, a leaving-class run, Undelete), so "Spare in use" counts
    // only the days after it: the days its last user used it as theirs are not a spare being used.
    if (r.system === 'Record' && r.serial && ((r.field === 'role' && r['new'] === 'spare') || undelete) && (!st.becameSpare[r.serial] || r.when > st.becameSpare[r.serial])) st.becameSpare[r.serial] = r.when;
    // A device brought back by Undelete, or by Undo of its delete (rule 58: Google Admin may still show it deprovisioned).
    if (undelete) st.undeletedOn[r.serial] = true;
    if (r.system !== 'GAdmin' || r.result !== 'done' || !Actions.COPY_FIELD[r.field] || r.field === 'deprovision') return st;
    var m = st.lastDone[r.serial] = st.lastDone[r.serial] || {};
    if (!m[r.field] || r.when >= m[r.field].when) m[r.field] = { when: r.when, 'new': r['new'] };
    if (r.field === 'notes') {
      var seen = st.notesTexts[r.serial] = st.notesTexts[r.serial] || [], text = Plan.deviceNotesPart(r['new']);
      var at = seen.indexOf(text);
      if (at >= 0) seen.splice(at, 1);
      seen.push(text); // the last one is the text of the tool's latest write
      if (seen.length > 6) seen.shift();
    }
    return st;
  },

  // Folds the rows of Store.readLogColumns(Audit.LOG_COLS, ...) into the state, in order.
  foldColumns_: function (st, c) {
    for (var i = 0; i < c.rows; i++) {
      var r = {};
      for (var k = 0; k < Audit.LOG_COLS.length; k++) r[Audit.LOG_COLS[k]] = c.cols[Audit.LOG_COLS[k]][i];
      Audit.foldRow_(st, r);
    }
    return st;
  },

  // The look-back's state for this call: the checkpoint's, with the Log's rows after it folded in, or every row folded when no checkpoint fits.
  // It reads only the columns the checks use, each once (T45, H2). A call that read a good many rows past the checkpoint saves a newer one.
  lookBack_: function () {
    var base = LogIndex.auditBase(), mark = LogIndex.mark_();
    var st = base ? base.state : Audit.foldNew_();
    var c = Store.readLogColumns(Audit.LOG_COLS, base ? base.covers + 1 : 2);
    Audit.foldColumns_(st, c);
    LogIndex.offerAudit(st, c.first + c.rows - 1, base, c.rows, mark);
    return st;
  },

  // Every finding at a school ('' = every school), hidden ones marked.
  // flags: for a preview (T14), the flags to work out with instead of the saved ones.
  list: function (school, flags) {
    school = String(school || '');
    flags = flags || Audit.flags();
    var on = {};
    flags.forEach(function (f) { if (f.on) on[f.id] = f; });
    var devices = Store.read('Devices');
    var peopleRows = Store.read('People');
    var byEmail = Views.byKey(peopleRows, 'email');
    // T85 (rule 96): a manual user has no Google account or IIQ record, so the checks that read one of those from every person leave
    // them out (googlePeople); the checks that start from a device keep them, and name them, through byEmail.
    var googlePeople = peopleRows.filter(function (p) { return !Core.isManual(p); });
    var peopleIx = Audit.peopleIndex(peopleRows); // one index of names for the "GAdmin names a different user" check on every device
    var find = Views.finder(byEmail); // People, then Former_People (T48): names only; the checks below use byEmail
    var g = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    var deleted = Views.byKey(Store.read('Deleted_Devices'), 'serial');
    var techs = Views.byKey(Store.read('Techs'), 'email');
    var hidden = Views.byKey(Store.read('Audit_Hidden').filter(function (h) { return !h.until || h.until >= today_(); }), 'findingId');
    var pdq = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    var meraki = Views.byKey(Store.read('Meraki_Copy'), 'serial');
    var usage = Store.read('Usage');
    var lastUse = {};
    usage.forEach(function (u) { if (!lastUse[u.user] || u.date > lastUse[u.user].date) lastUse[u.user] = u; });
    var idleN = (flags.filter(function (f) { return f.id === 'idle'; })[0] || {}).n || 20;
    // Idle and unused count weekdays (rule 40). Usage checks stay quiet in the quiet window (rule 41)
    // and are on or off per school and role (rule 42, 43).
    var quiet = Audit.quiet(today_(), District.get().values);
    // The day the last quiet window ended: Google Admin keeps 30 days of activity, so after a summer nothing has a last active day yet, and a
    // device that has not been signed in to is not "idle" for the weeks nobody was at school. Idle and unused count from the later of this day
    // and the day the device was added (idleFrom_ below).
    var summerNow = Rollover.summerOf(today_(), District.get().values), quietEnd = summerNow.ended ? summerNow.to : '';
    var usageSwitches = Audit.usageSetting();
    // Technicians sign in to staff laptops to work on them: their sign-ins say nothing about who uses the laptop (T16, T69).
    var staffByUser = {};
    googlePeople.forEach(function (p) { if (p.role === 'staff' && !techs[p.email]) staffByUser[String(p.email).split('@')[0]] = p.email; });
    // A "give it to" fix leaves out a suspended account (rule 69); the finding stays.
    var giveable = function (email) { return !(byEmail[email] && byEmail[email].suspended === 'yes'); };
    var today = today_();
    var useBy = Audit.useCounts(usage, today, techs); // T64: who signed in on how many of each device's recent active days
    var copiesRan = Object.keys(g).length > 0 && Object.keys(pdq).length > 0;
    // Which school each class year belongs to: the school whose Students OU holds it (rule 46).
    var ouPaths = Views.byKey(Store.read('OU_Copy'), 'path');
    var classSchools = Object.keys(ouPaths).length ? Core.classYearSchools(Object.keys(ouPaths)) : null;
    var classHolders = Rollover.schools_(), classChecked = {}; // the schools that hold classes; devices whose school mismatch the other-school checks own (T70)
    var wend = Rollover.summerOf(today, District.get().values).end, unclearClass = {}; // classes up to wend - 1 have graduated; the devices of a class with no OU, by class and school (rule 85)
    // T71 (rule 64): a whole class behind, or leaving, is one finding of a summer step (Management → Rollover); those devices'
    // own grade-only "behind", suspended-account, wrong-OU and other-school findings give way to it. A stray device keeps its own.
    // A step an admin skipped for the school year hides that school's per-device findings too (rule 86), even with the summer check switched off.
    var wsets = classSchools ? SummerWrite.sets(today, District.get().values, peopleRows, devices, Store.read('GAdmin_Copy'), Store.read('Audit_Hidden'), Store.read('Former_People'),
      on.summer && on.batchSchool ? on.batchSchool.n : Infinity, Rollover.skippedBy_(Rollover.summerOf(today, District.get().values).schoolYear)) : { advance: {}, leaving: {} };
    var inRecord = Views.byKey(devices, 'serial');
    // One look back through the Log for every check that looks back through it (T45, H2), kept as a checkpoint (LogIndex.js) so that a
    // call reads only the rows added since: the same answers as folding every row.
    var look = Audit.lookBack_();
    var lastDone = look.lastDone, addedOn = look.addedOn, personChanged = look.personChanged, userWrite = look.userWrite, undeletedOn = look.undeletedOn,
      lastW = look.lastW, becameSpare = look.becameSpare, notesTexts = look.notesTexts || {};
    // The GAdmin fields the tool itself has queued for each device (D9): the compare below leaves exactly those alone, so a hand change to
    // any other field of a device with a write waiting is still found.
    var queuedNow = GAdminQueue.queuedFields(Store.read('Waiting'));
    var isQueued = function (serial, field) { return !!(queuedNow[serial] && queuedNow[serial][field]); };
    var neverWritten = {};
    var lostBy = {}, spareFor = {};
    devices.forEach(function (d) {
      var c = g[d.serial];
      if (d.role === 'assigned' && d.person && c && c.status === 'DISABLED') lostBy[d.person] = d;
      if (d.role === 'spare' && c && c.latestUser && Number(c.activeDays) >= 1) spareFor[c.latestUser] = d.serial;
    });
    var out = [];

    function nameOf(email) { return Views.displayName(find(email)) || email; }
    function first(email) { return nameOf(email).split(' ')[0]; }
    /** @return {string} "X used SERIAL on 8 of its last 10 active days; the owner on 0." (T64 evidence), or '' without usage. */
    function useLine(serial, email, owner) {
      var u = useBy[serial];
      if (!u) return '';
      return nameOf(email) + ' used ' + serial + ' on ' + (u.by[email] || 0) + ' of its last ' + u.total + ' active days' + (owner ? '; ' + nameOf(owner) + ' on ' + (u.by[owner] || 0) : '') + '.';
    }
    /** @return {string} the last day Google Admin or PDQ saw the device used, or ''. */
    function lastDay(serial) { return (g[serial] && g[serial].lastActive) || localDay_((pdq[serial] && pdq[serial].lastSeen) || ''); }
    function who(email) {
      var p = find(email);
      if (!p) return email;
      if (p.former) return nameOf(email);
      return nameOf(email) + (p.role === 'staff' ? ' (' + p.school + ' staff)' : p.grade ? ' (' + Audit.ordinal(p.grade) + ')' : '');
    }
    /** @return {?Object} the Audit_Hidden row of a per-person exception for the finding's person, or for any person it names. */
    function personRule_(f) {
      var all = [f.person].concat(f.persons || []), hit = null;
      all.forEach(function (p) { if (!hit && p) hit = hidden['person:' + f.check + ':' + p] || null; });
      return hit;
    }
    function add(check, d, text, fixes, extra) {
      if (!on[check] || (quiet && Audit.USAGE_CHECKS[check])) return;
      var f = Object.assign({
        id: check + ':' + (d.serial || d.person), check: check, level: on[check].level, icon: on[check].icon,
        school: d.school || '', serial: d.serial || '', person: d.person || '', text: text, fixes: fixes || []
      }, extra || {});
      // T73: a finding with no school yet shows under every school (and says so), so nothing hides behind a filter.
      if (school && f.school && f.school !== school) return;
      f.noSchool = !!school && !f.school && !f.districtWide; // a finding about the whole district is not "no school yet"; it shows at every school as it is
      // Line 2 (T30): the facts that decide the fix, from the nightly copies.
      if (f.facts === undefined) {
        var c0 = f.serial && g[f.serial], w0 = f.serial && pdq[f.serial];
        f.facts = c0 ? 'Google Admin: ' + (c0.lastActive ? 'last active ' + c0.lastActive : 'no active day') + (c0.latestUser ? ', last user ' + who(c0.latestUser) : '') + ', OU ' + Audit.ou(c0.orgUnit)
          : w0 ? 'PDQ: ' + w0.hostname + ', last seen ' + localDay_(w0.lastSeen) + (w0.lastUser ? ', last user ' + w0.lastUser : '') : '';
      }
      // Hidden one finding at a time, or (T13) one check for one person on every device, now and later.
      // A finding about several people (a swap) is hidden by an exception for any one of them (T68).
      var rule = hidden[f.id] || personRule_(f) || (f.serial && hidden['device:' + f.check + ':' + f.serial]);
      // D14: a hide of a one-list finding (Missing numbers, annotate, ...) covers the items it saw; an item added later shows the finding again.
      var items = Audit.LIST_CHECKS[f.check] ? f.devices || f.numbers : null;
      if (rule && items && rule.findingId === f.id && rule.list) {
        var covered = {};
        String(rule.list).split(' ').forEach(function (x) { covered[x] = true; });
        if (items.some(function (x) { return !covered[x]; })) rule = null;
      }
      f.hidden = rule ? { by: rule.tech, when: rule.when, until: rule.until || '', rule: rule.findingId, forPerson: /^person:/.test(rule.findingId), forDevice: /^device:/.test(rule.findingId), note: rule.note || '' } : null;
      out.push(f);
    }
    function days(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
    // Where idle and unused start counting (m1): the latest of the last active day, the day the last quiet window ended and the day the device
    // was added. '' when none of them is known (the device has never been seen and nothing says when to start: it counts as idle at once).
    function idleFrom_(last, serial) {
      var a = addedOn[serial];
      return [String(last || ''), quietEnd, a ? localDay_(a.when) : ''].sort().pop();
    }
    // The days a spare was used (rule 42). A spare the Log never saw become one keeps Google Admin's count of active days; one that became a spare
    // within Google Admin's window counts only the recorded Usage days after that day (technicians' own sign-ins never count).
    var usageDays = null;
    function spareDays(serial, c) {
      var since = becameSpare[serial];
      if (!since || days(localDay_(since), today) > Audit.GADMIN_WINDOW_DAYS) return Number(c.activeDays) || 0;
      if (!usageDays) { usageDays = {}; usage.forEach(function (u) { if (!techs[u.user]) (usageDays[u.serial] = usageDays[u.serial] || {})[u.date] = true; }); }
      return Object.keys(usageDays[serial] || {}).filter(function (day) { return day > localDay_(since); }).length;
    }
    /** @return {boolean} true while PDQ's name and last user may still be catching up with an assign or unassign (T73, rule 60): the check's N weekdays. */
    function pdqQuiet(serial, check, school) {
      var at = personChanged[serial];
      return !!at && !!on[check] && Audit.weekdays(localDay_(at), today, school) < on[check].n;
    }

    // m4: an address that has left the user list while its device (or flag, or hidden exception) is still on it, and a current account with the same
    // Google id, student number or (weakest) name at the school: probably a renamed address, not a leaver and a newcomer. Found here, before the
    // devices are looked at, so the plain "no Google account" finding gives way to it; a finding offers the join, nothing is joined by itself.
    var renamed = {};
    var accountsNow = googlePeople.filter(function (p) { return !Core.hasLeft(p); });
    if (on.renamed && accountsNow.length) {
      var formerBy = Views.byKey(Views.formerRows(), 'email'), heldKeys = {}, flagRows = Flags.rows(), hiddenRows = Store.read('Audit_Hidden');
      devices.forEach(function (d) { if (d.person) heldKeys[d.person] = true; });
      flagRows.forEach(function (r) { heldKeys[r.person] = true; });
      hiddenRows.forEach(function (h) { var m = /^person:[^:]+:(.+)$/.exec(h.findingId); if (m) heldKeys[m[1]] = true; });
      Object.keys(formerBy).forEach(function (k) {
        if (!heldKeys[k] || byEmail[k] || Core.isManualKey(k) || !formerBy[k].firstName && !formerBy[k].secondId && !formerBy[k].googleId) return;
        var held = ManualUsers.holds_(k, devices, flagRows, hiddenRows);
        if (!held.devices.length && !held.flags.length && !held.hides.length) return;
        var m = ManualUsers.match_(formerBy[k], accountsNow);
        if (m) renamed[k] = { match: m, held: held, former: formerBy[k] };
      });
    }
    var bySchoolNumber = {};
    var assignedTo = {};
    devices.forEach(function (d) {
      var p = byEmail[d.person];
      var person = Actions.person(p);
      var c = g[d.serial];
      if (d.number) {
        var numberAt = d.school + ' ' + Plan.numberKey(d.role, d.number); // L03 and L3 are one number (rule 39)
        (bySchoolNumber[numberAt] = bySchoolNumber[numberAt] || []).push(d);
      }
      if (d.role === 'assigned' && d.person) (assignedTo[d.person] = assignedTo[d.person] || []).push(d);

      if (d.role === 'assigned' && Core.hasLeft(p) && !wsets.leaving[d.serial]) { // rule 73: left = the account is suspended, nothing else
        add('leaver', d, d.serial + ' is assigned to ' + nameOf(d.person) + ', whose Google account is suspended.',
          Audit.returnFixes(d.serial, 'account suspended'),
          { evidence: ['The account is suspended in Google Admin. ' + d.serial + (lastDay(d.serial) ? ' was last active ' + lastDay(d.serial) + '.' : ' has no recorded active day.')] });
      }
      // A loaner that should stay at school (T13 answer 5): used since the
      // district network last saw it, N days ago or more.
      var w = pdq[d.serial], mk = meraki[d.serial];
      var used = [c && c.lastActive, w && localDay_(w.lastSeen || '')].filter(Boolean).sort().pop() || '';
      if (mk && mk.lastSeen && Audit.stayLoaner(d) && on.offnet && Audit.usageOn(usageSwitches, 'offnet', d.school, d.role)) {
        var seen = localDay_(mk.lastSeen);
        // T73, rule 40: weekdays, so a weekend or a holiday week-end does not send a loaner "home".
        if (used > seen && Audit.weekdays(seen, today, d.school) >= on.offnet.n) {
          add('offnet', d, Audit.roleText(d) + ' ' + d.serial + ' was used on ' + used + ', but the district network last saw it on ' + seen +
            ' (' + Audit.weekdays(seen, today, d.school) + ' ' + Audit.dayWord(seen, today, d.school) + ' ago' + (mk.ap ? ', ' + mk.ap : '') + '). It may have gone home.', [],
            { facts: 'Meraki: ' + mk.network + (mk.ssid ? ', ' + mk.ssid : '') + (c && c.latestUser ? '; Google Admin last user ' + who(c.latestUser) : '') });
        }
      }
      // T31: a device only Meraki knows (a MAC in the record, no Google Admin or PDQ record).
      if (mk && d.mac && !c && !w && on.netUnseen && (!mk.lastSeen || Audit.weekdays(localDay_(mk.lastSeen), today, d.school) >= idleN)) {
        add('netUnseen', d, Audit.roleText(d) + ' ' + d.serial + (d.room ? ' (' + d.room + ')' : '') + (mk.lastSeen ? ' was last seen by Meraki on ' + localDay_(mk.lastSeen) + ', ' +
          Audit.weekdays(localDay_(mk.lastSeen), today, d.school) + ' ' + Audit.dayWord(localDay_(mk.lastSeen), today, d.school) + ' ago.' : ': Meraki has never seen its MAC ' + d.mac + '.'), []);
      }
      if (mk && !mk.lastSeen && Audit.stayLoaner(d) && Audit.usageOn(usageSwitches, 'offnet', d.school, d.role) && used && Audit.weekdays(used, today, d.school) <= 3) { // weekdays, so a weekend does not drop a loaner (rule 40)
        add('macUnknown', d, Audit.roleText(d) + ' ' + d.serial + ' was used on ' + used + ', but Meraki has never seen its MAC' + (mk.mac ? ' (' + mk.mac + ')' : '') +
          ', so the off-network check cannot watch it. It may be showing Meraki a different MAC.', []);
      }
      // In service but unused (T13 round 34, rules 40 and 42): the idle check's weekdays, for each role an admin
      // switched on at this school. Lab stations and assigned Windows laptops start on; loaners (they are not lent
      // in the tool, rule 55), kiosks and equipment start off. Spares are meant to sit: they are checked for being used instead.
      var unusedRole = d.role === 'assigned' ? (!c && w ? (Core.isDesktopChassis(w.chassis) ? 'windows desktop' : 'windows laptop') : '') : d.role; // rule 42: desktops start off
      var unusedFrom = idleFrom_(used, d.serial);
      if (unusedRole && (c || w) && Audit.usageOn(usageSwitches, 'unused', d.school, unusedRole) && (!unusedFrom || Audit.weekdays(unusedFrom, today, d.school) >= idleN)) {
        add('unused', d, (/^windows /.test(unusedRole) ? (w.hostname + ' (' + d.serial + (d.person ? ', ' + who(d.person) : '') + ')') : Audit.roleText(d) + ' ' + d.serial) +
          (used ? ' was last ' + (c ? 'active ' : 'seen by PDQ ') + used + ', ' + Audit.weekdays(used, today, d.school) + ' ' + Audit.dayWord(used, today, d.school) + ' ago.' :
            ' has no active day' + (unusedFrom ? ' in the ' + Audit.weekdays(unusedFrom, today, d.school) + ' ' + Audit.dayWord(unusedFrom, today, d.school) + ' since ' + Audit.sinceWhy_(unusedFrom, quietEnd) : '') + '.'), []);
      }
      // Register: the person and the device don't fit; school and grade (the OU wins, T13 note 1).
      if (d.role === 'assigned' && p && !techs[d.person] && !Core.isManual(p)) {
        // A staff OU is a school's own staff OU or a District "staff OU name"; a student OU is a school's class-year OU (T70).
        var staffOu = c && Audit.staffOu(c.orgUnit), studentOu = c && !!Core.classYearOu(c.orgUnit || '');
        var windows = !c && w;
        if (p.role === 'student' && (windows || staffOu)) {
          add('dontFit', d, who(d.person) + ' is a student but holds ' + (windows ? 'Windows laptop ' + w.hostname + ' (' + d.serial + ')' : 'staff Chromebook ' + d.serial + ' (' + Audit.ou(c.orgUnit) + ')') +
            '. Students use Windows only in the high school labs; hide this for an IEP exception.', [], { id: 'dontFit:' + d.serial });
        } else if (p.role === 'staff' && studentOu) {
          add('dontFit', d, who(d.person) + ' is staff but holds ' + d.serial + ', which sits in a student class-year OU (' + Audit.ou(c.orgUnit) + ').', [], { id: 'dontFit:' + d.serial });
        }
        // Rule 94: the flag, never IIQ's out-of-district location, says a student is out-of-district; a flag changes no check.
        if (p.role === 'student' && p.transition !== 'yes' && classSchools && classHolders.indexOf(d.school) >= 0) {
          classChecked[d.serial] = true; // the school mismatch is this check's, so the OU's school check stays quiet (T70)
          var ouM = p.orgUnit ? Core.classYearOu(p.orgUnit) : null; // the OU the student sits in decides the class year (rule 63)
          var cy = ouM ? ouM.classYear : String(Core.classYearFromEmail(p.email) || '');
          var holders = cy ? (classSchools[cy] || []) : [];
          // The nightly OU copy may not hold a new OU yet (the day it is made): the OU the student sits in counts too, so Audit and Assign do not
          // point opposite ways (both read the student's own OU, Core.studentPlace).
          if (ouM && holders.indexOf(ouM.school) < 0) holders = holders.concat([ouM.school]);
          if (holders.length === 1 && holders[0] !== d.school && !wsets.leaving[d.serial]) {
            var iiqSays = ouM && p.schoolSource === 'IIQ' && p.school !== holders[0] ? 'IIQ says ' + p.school + '; the Google OU wins. Update IIQ by hand.' : '';
            // A graduate's device becomes a spare at the school it was at (rules 64, 86): moving it to the school the class graduated from
            // would go against that, so only Unassign is offered, and a graduated class never collapses into a "move them all" batch finding.
            var graduated = Number(cy) > 0 && Number(cy) <= wend - 1;
            add('otherSchool', d, who(d.person) + ' is in the class of ' + cy + ', which Google Admin keeps at ' + holders[0] + ', but ' + d.serial + ' belongs to ' + d.school + ' in the record.',
              (graduated ? [] : [{ label: 'Move ' + d.serial + ' to ' + holders[0] + ' in the record', past: 'Moved', fn: 'editDevice', args: [d.serial, { school: holders[0] }, {}] }]).concat(
                [{ label: 'Unassign (it becomes a spare)', past: 'Unassigned', fn: 'unassignDevice', args: [d.serial] }]),
              { id: 'otherSchool:' + d.serial, facts: iiqSays || undefined, group: graduated ? undefined : { cy: cy, from: d.school, to: holders[0] } });
          } else if (holders.length === 0) {
            // Rule 85: one finding for the class, not one for each device. A class year at two schools is the top-level finding below
            // (outside the summer switching) or the switching itself (inside it): no per-device finding for it.
            var uk = (cy || 'unknown') + ':' + d.school;
            (unclearClass[uk] = unclearClass[uk] || { cy: cy, school: d.school, list: [] }).list.push(d);
          }
        }
      }
      // Register: the assigned address has no Google account at all.
      if (d.person && !p && peopleRows.length && !(renamed[d.person] && renamed[d.person].match.kind !== 'name')) {
        var stem = String(d.person).split('@')[0].replace(/\d+$/, '');
        var now = peopleRows.filter(function (q) { return !Core.hasLeft(q) && String(q.email).split('@')[0].replace(/\d+$/, '') === stem; });
        if (now.length === 1) {
          add('noAccount', d, d.serial + ' is assigned to ' + d.person + ', which is no longer an account; it is probably ' + who(now[0].email) + ' (' + now[0].email + '), whose email changed.',
            [{ label: 'Assign to ' + now[0].email, past: 'Assigned', fn: 'assignDevice', args: [d.serial, now[0].email] }].concat(Audit.returnFixes(d.serial, 'no Google account')), { other: now[0].email });
        } else {
          var left = find(d.person);
          add('noAccount', d, d.serial + ' is assigned to ' + (left ? who(d.person) + ' (' + d.person + '), who is no longer in the user list (since ' + left.removed + '; the tool counts only a suspended account as having left)' : d.person + ', which has no Google account: deleted, or typed wrong') + '.',
            Audit.returnFixes(d.serial, 'no Google account'));
        }
      }
      // Register "record-only": neither Google Admin nor PDQ has it. Devices only
      // Meraki sees (a MAC in the record), equipment and panels are left out.
      var added = addedOn[d.serial], addedDay = added ? localDay_(added.when) : '';
      if (!c && !w && !pdq[String(d.serial).toUpperCase()] && !d.mac && copiesRan && !Audit.untracked(d) && !(added && Audit.weekdays(addedDay, today, d.school) < on.recordOnly.n)) {
        add('recordOnly', d, Audit.roleText(d) + ' ' + d.serial + (d.model ? ' (' + d.model + ')' : '') + (d.person ? ', ' + who(d.person) + ',' : '') +
          (added ? ' was ' + (/^Import/.test(added.action) ? 'imported' : 'added') + ' on ' + addedDay + ' but has not enrolled in Google Admin or checked in to PDQ since: not set up yet, or a typo in the serial.'
            : ' is in the record, but neither Google Admin nor PDQ has it: a typo in the serial, or a device that is gone.'),
          [{ label: 'Delete (' + (added ? 'not here' : 'gone') + ')', past: 'Deleted', fn: 'deleteDevice', args: [d.serial, 'other: ' + (added ? 'never enrolled after it was added' : 'gone, not in Google Admin or PDQ')] }], { facts: '' });
      }
      // T46, T73 (rule 60): a spare in PDQ. A Windows spare (Google Admin does not have it) may stay there on purpose:
      // a quiet Check that hides like any finding, with no push to remove it. A Chromebook or kiosk spare (Google Admin
      // has it, or its model says so) has no business in PDQ: a Fix, with the manual remove step.
      if (d.role === 'spare' && w) {
        var changeRole = { label: 'Change role…', past: 'Role changed', fn: 'fillDevice', ask: 'fill', need: ['role', 'room'], noRoles: ['spare', 'assigned'],
          roomNeeded: !!Core.roomWhy(d, w), args: [d.serial, {}, {}] };
        if (c || /chrom/i.test(d.model || w.model || '')) {
          add('chromeInPdq', d, 'Spare ' + d.serial + ' is a Chromebook or kiosk, and PDQ still lists it as ' + w.hostname + '. Only Windows devices belong in PDQ.',
            [changeRole, { label: 'Remove it from PDQ…', manual: 'PDQ can only be changed in PDQ Connect (’Gansett only reads it). Find ' + d.serial + ' there and delete the device. ' +
              'This finding goes away after the next nightly PDQ copy no longer lists it.' }]);
        } else {
          // Rule 88: the technician answers "Deliberately a spare"; the answer is kept on the device and the finding does not come back.
          if (d.deliberateSpare !== 'yes') {
            add('spareInPdq', d, 'Spare ' + d.serial + ' is not a Chromebook, and PDQ still lists it as ' + w.hostname + '. Deliberate? A Windows spare may stay in PDQ; answer "Deliberately a spare" if it is meant to.',
              [{ label: 'Deliberately a spare', past: 'Marked as deliberate', fn: 'editDevice', args: [d.serial, { deliberateSpare: 'yes' }, {}] }, changeRole]);
          }
        }
      }
      // T46: school and role are required; a kiosk, equipment and a desktop need a room.
      var lacks = [];
      if (!d.school) lacks.push('school');
      if (!d.role) lacks.push('role');
      var roomFor = !Core.cleanRoom(d.room) && Core.roomWhy(d, w);
      if (roomFor) lacks.push('room (a ' + roomFor + ' needs one)');
      if (lacks.length) {
        add('incomplete', d, d.serial + (d.model ? ' (' + d.model + ')' : '') + ' has no ' + lacks.join(', no ') + '.',
          [{ label: 'Fill in…', past: 'Filled in', fn: 'fillDevice', ask: 'fill', roomNeeded: !!roomFor, assigned: d.role === 'assigned', noRoles: ['assigned'],
              need: (!d.school ? ['school'] : []).concat(!d.role ? ['role'] : []).concat(roomFor ? ['room'] : []), args: [d.serial, {}, {}] }]);
      }
      if (!c) return;
      if (c.status === 'DEPROVISIONED') {
        // A device that was undeleted and is still deprovisioned (rule 52: the tool cannot re-enroll it) is not nudged to be deleted again.
        if (undeletedOn[d.serial]) {
          add('deprovisioned', d, d.serial + ' was brought back (Undelete, or Undo of its delete) as ' + Audit.roleText(d) + ', but Google Admin still shows it deprovisioned: re-enroll it in Google Admin by hand (the tool cannot).', []);
          return;
        }
        add('deprovisioned', d, d.serial + ' is deprovisioned in Google Admin but still in inventory as ' + Audit.roleText(d) + '.',
          [{ label: 'Delete (e-waste)', past: 'Deleted', fn: 'deleteDevice', args: [d.serial, 'e-waste: deprovisioned in Google Admin'] }]);
        return;
      }
      if (c.status && c.status !== 'ACTIVE' && !(d.person && spareFor[d.person])) {
        add('disabled', d, d.serial + ' (' + Audit.roleText(d) + (d.person ? ', ' + who(d.person) : '') + ') is ' + String(c.status).toLowerCase().replace(/_/g, ' ') +
          ' in Google Admin, and nothing replaces it' + (d.person ? ': ' + nameOf(d.person) + ' may have no working device.' : '.'), []);
      }
      if (c.status === 'DISABLED' && c.disabledSeen && c.lastSync && c.lastSync > c.disabledSeen) {
        add('disabledOnline', d, d.serial + (d.person ? ' (' + who(d.person) + ')' : '') + ' is disabled in Google Admin, but it reported to Google on ' +
          c.lastSync.slice(0, 16).replace('T', ' ') + ', after it was first seen disabled on ' + localDay_(c.disabledSeen) + '.', [],
          { facts: mk && mk.lastSeen ? 'Meraki: ' + mk.network + (mk.ap ? ', ' + mk.ap : '') + ', ' + mk.lastSeen.slice(0, 16).replace('T', ' ') : 'Google Admin: last IP ' + (c.lastIp || 'unknown') + (c.wanIp ? ', public IP ' + c.wanIp : '') });
      }

      var want = Plan.gadminTarget(d, person, c.annotatedUser);
      var ouWrong = !!(want.orgUnitPath && c.orgUnit && c.orgUnit !== want.orgUnitPath);
      if (ouWrong && !wsets.leaving[d.serial] && !isQueued(d.serial, 'orgUnitPath')) { // a queued move is about to be written, not wrong
        var ouDone = lastDone[d.serial] && lastDone[d.serial].orgUnitPath;
        var byHandOu = ouDone && ouDone['new'] === want.orgUnitPath ? ' Moved by hand: the tool put it there on ' + localDay_(ouDone.when) + '.' : '';
        // An assigned device goes by its person's class-year OU; any other role by its school's role OU (T57, rule 38).
        var byRole = d.role !== 'assigned';
        if (byRole) {
          add('ou', d, d.serial + ' (' + Audit.roleText(d) + ') sits in ' + Audit.ou(c.orgUnit) + '; the ' + d.role + ' OU for ' + d.school + ' is ' + Audit.ou(want.orgUnitPath) + '.' + byHandOu,
            [{ label: 'Move to ' + Audit.ou(want.orgUnitPath), past: 'Moved to ' + Audit.ou(want.orgUnitPath), fn: 'resyncDevice', args: [d.serial, { fields: ['orgUnitPath'] }] }]);
        } else {
          var cyOu = (/\/(\d{4})$/.exec(want.orgUnitPath) || [])[1];
          add('ou', d, d.serial + ' is in the wrong OU' + (d.person ? ' for ' + nameOf(d.person) : '') + '.',
            [{ label: d.person ? 'Move to ' + first(d.person) + '’s grade OU (' + Audit.ou(want.orgUnitPath) + ')' : 'Move to ' + Audit.ou(want.orgUnitPath),
              past: 'Moved to ' + Audit.ou(want.orgUnitPath), fn: 'resyncDevice', args: [d.serial, { fields: ['orgUnitPath'] }] }],
            { evidence: [(!d.person ? 'The OU it belongs in is ' + Audit.ou(want.orgUnitPath) + '.'
              : p && p.grade && cyOu ? nameOf(d.person) + ' is in ' + Audit.ordinal(p.grade) + ' grade, class of ' + cyOu + '; the class-year OU is ' + Audit.ou(want.orgUnitPath) + '.'
              : 'The OU for ' + nameOf(d.person) + ' is ' + Audit.ou(want.orgUnitPath) + '.') + byHandOu] });
        }
      }
      // A staff Chromebook in Spares or a student OU while the school's staff OU is blank: the tool leaves it alone (rules 38, 51), so it is for a human.
      var staffNote = !want.orgUnitPath && d.role === 'assigned' && p && (p.role === 'staff' || Core.isManual(p)) ? Plan.staffOuNote(d, Actions.person(p), c.orgUnit) : null;
      if (staffNote) {
        // Rule 96: a manual user sits in no OU the tool knows, so their device is left where it is, the same note as for staff with no staff OU.
        add('ou', d, d.serial + ' is assigned to ' + nameOf(d.person) + ' but sits in ' + Audit.ou(c.orgUnit) + ', and ' + (Core.isManual(p) ? 'the tool knows no OU for a manual user' : 'the staff OU for ' + d.school + ' is blank') + ': the tool leaves the OU alone. Move it by hand.', [], { level: 'check' });
      }
      var ouSchool = Core.schoolOfOu(c.orgUnit);
      if (!ouWrong && ouSchool && ouSchool !== d.school && !isQueued(d.serial, 'orgUnitPath') && !classChecked[d.serial] && !Core.transitionKid(c.orgUnit) && ouSchool !== 'OOD') { // a Transition OU is no school's own, and out-of-district placements sit in the OOD school's OU
        // m6: say what would clear it. A spare, loaner or lab station of a school with no OU for that role (the leaving-class step makes spares at a school
        // with no Spare OU) is left where it is by design, so the finding names the setting; any other one is for a person to move.
        var roleOuHint = d.role !== 'assigned' && !Core.roleOuFor(d.school, d.role, Core.getSchools())
          ? ' ' + d.school + ' has no OU set for a ' + d.role + ', so the tool leaves it where it is: an admin sets that OU in Management \u2192 Schools, or the device is moved in Google Admin.'
          : ' Move it in Google Admin, or change its school in the record.';
        add('school', d, d.serial + ' is at ' + d.school + ' in the record but sits in ' + Audit.ou(c.orgUnit) + ' in Google Admin.' + roleOuHint, []);
      }

      var named = Audit.namedUser(c.annotatedUser, peopleRows, techs, peopleIx);
      if (named && named !== d.person && !isQueued(d.serial, 'annotatedUser')) {
        // T73: while the tool's own last write of the annotated user was refused or unknown, Google Admin naming someone
        // else is that write not landing (a partly failed swap), not a change by hand: "Assign to <them>" would undo the
        // swap on this device, so only the resync is offered.
        var unfinished = userWrite[d.serial] && /^(refused|unknown)$/.test(userWrite[d.serial].result);
        add('annotated', d, 'Google Admin names ' + who(named) + ' on ' + d.serial + '; the record says ' + (d.person ? who(d.person) : 'nobody (' + Audit.roleText(d) + ')') + '.',
          [{ label: 'Write the record to Google Admin', past: 'Written', fn: 'resyncDevice', args: [d.serial, { fields: ['annotatedUser', 'annotatedLocation'] }] }].concat(
            byEmail[named] && !unfinished && giveable(named) ? [{ label: 'Assign to ' + nameOf(named), past: 'Assigned to ' + nameOf(named).split(' ')[0], fn: 'assignDevice', args: [d.serial, named] }] : []),
          { other: named });
      }

      if (c.status === 'ACTIVE' && !(d.person && !p)) {
        var done = lastDone[d.serial];
        // The tool writes only the fields a change touches (D9), so a field absent from its writes matched only if it has written the
        // annotated fields of this device at all; a device it has written only notes or an OU on has not been brought in line yet.
        var wroteAnnotated = !!(done && (done.annotatedUser || done.annotatedLocation || done.annotatedAssetId));
        var fieldsOf = { annotatedUser: 'annotatedUser', annotatedLocation: 'annotatedLocation', annotatedAssetId: 'assetId' };
        var behind = [], byHand = [];
        Object.keys(fieldsOf).forEach(function (f) {
          if (isQueued(d.serial, f)) return; // the tool has this field queued: Google Admin is about to be written, not behind
          if (f === 'annotatedUser' && named && named !== d.person) return; // the "names a different user" check
          if (f !== 'annotatedAssetId' && (wsets.advance[d.serial] || wsets.leaving[d.serial])) return; // a summer step's finding (T71)
          var has = String(c[fieldsOf[f]] || ''), wantV = String(want[f] || '');
          if (has === wantV) return;
          if (!wroteAnnotated) return;
          // The tool writes only fields that differ, so a field it never wrote matched
          // at the last write. The Asset ID follows the record alone: a change is by hand.
          // The user and location follow the person, whose name, grade or school can move.
          if (done[f] ? String(done[f]['new']) !== has : f === 'annotatedAssetId') byHand.push({ field: f, has: has, wrote: done[f] ? String(done[f]['new']) : '' });
          else behind.push({ field: f, has: has, want: wantV });
        });
        var anyDiff = !wroteAnnotated && Object.keys(fieldsOf).some(function (f) {
          return !isQueued(d.serial, f) && !(f === 'annotatedUser' && named && named !== d.person) && String(c[fieldsOf[f]] || '') !== String(want[f] || '');
        });
        if (anyDiff) (neverWritten[d.school] = neverWritten[d.school] || []).push(d.serial);
        // The device notes in Google Admin, compared directly: the text part against the record's notes as a write would leave it (the history
        // lines aside, cut at the same length). Whenever Google Admin's text is no longer what the tool last wrote there, or the record has notes, a difference is
        // either someone's change by hand (Google Admin's notes are no longer what the tool last wrote) or the record's notes not having
        // reached Google Admin (a missed write, a rejected or never-sent one): "behind". What the tool has queued is left alone.
        var typed = Plan.deviceNotesPart(c.notes);
        var heldText = Plan.deviceNotesPart(Plan.notesWithHistory(d.notes, Plan.parseHistory(c.notes)));
        // A record with no notes is compared only when Google Admin's text is no longer what the tool last wrote there: text typed there before
        // the tool's first write stays (every write since has kept it), text typed after one is someone's change.
        var written = notesTexts[d.serial] || [], changedSince = written.length > 0 && written[written.length - 1] !== typed;
        if (!isQueued(d.serial, 'notes') && typed !== heldText && (d.notes || changedSince)) {
          // The tool once wrote the record's text and Google Admin differs now: changed by hand. It never wrote it: the write did not arrive.
          if ((notesTexts[d.serial] || []).indexOf(Plan.deviceNotesPart(String(d.notes || ''))) >= 0) byHand.push({ field: 'notes', has: typed, wrote: Plan.deviceNotesPart(String(d.notes || '')) });
          else behind.push({ field: 'notes', has: typed, want: heldText });
        }
        if (behind.length) {
          add('behind', d, 'Google Admin is behind the record on ' + d.serial + (d.person ? ' (' + who(d.person) + ')' : '') + ': ' + behind.map(function (x) {
            return Audit.FIELD_NAMES[x.field] + ' "' + x.has + '" should be "' + x.want + '"';
          }).join('; ') + '.', [{ label: 'Write the record to Google Admin', past: 'Written', fn: 'resyncDevice',
            args: [d.serial, { fields: behind.map(function (x) { return x.field; }) }] }], { id: 'behind:' + d.serial });
        }
        if (byHand.length) {
          // "Put it back" writes the fields this finding is about and leaves the rest of the device alone (D9).
          var fixes = [{ label: 'Put it back from the record', past: 'Put back', fn: 'resyncDevice', args: [d.serial, { fields: byHand.map(function (x) { return x.field; }) }] }];
          byHand.forEach(function (x) {
            if (x.field === 'annotatedAssetId' && x.has && Plan.numbered(d.role)) fixes.push({ label: 'Take ' + x.has + ' into the record', past: 'Taken', fn: 'setNumber', args: [d.serial, x.has, {}] });
            if (x.field === 'notes') fixes.push({ label: 'Copy the notes into the record', past: 'Copied', fn: 'editDevice', args: [d.serial, { notes: x.has }, {}] });
          });
          add('outside', d, 'Someone changed ' + d.serial + ' by hand in Google Admin: ' + byHand.map(function (x) {
            return Audit.FIELD_NAMES[x.field] + ' is "' + x.has + '"' + (x.wrote ? ', the tool wrote "' + x.wrote + '"' : '');
          }).join('; ') + '.', fixes, { id: 'outside:' + d.serial });
        }
      }

      var latest = c.latestUser;
      if (d.role === 'spare' && lostBy[latest] && Number(c.activeDays) >= 1) {
        var gone = lostBy[latest];
        var goneG = g[gone.serial];
        // Rule 59: the first fix gives the owner the spare and deletes the lost device (reason lost), one transaction. A spare
        // at another school, or an owner no longer in the user list, cannot be the replacement (rules 5, 56): only Delete is offered.
        var lostFixes = gone.school === d.school && byEmail[gone.person] && giveable(gone.person) ? [{ label: 'Give ' + first(latest) + ' spare ' + d.serial + ' and delete lost ' + gone.serial, past: 'Given and deleted',
          fn: 'deleteDevice', args: [gone.serial, 'lost: disabled in Google Admin', { replacement: d.serial }], serials: [gone.serial, d.serial] }] : [];
        add('lost', gone, nameOf(latest) + '’s Chromebook ' + gone.serial + ' is disabled (lost); they use spare ' + d.serial + '.',
          lostFixes.concat([{ label: 'Delete lost ' + gone.serial, past: 'Deleted', fn: 'deleteDevice', args: [gone.serial, 'lost: disabled in Google Admin'] }]),
          { id: 'lost:' + gone.serial, other: latest, chipSerials: [gone.serial, d.serial], link: '→',
            evidence: [gone.serial + (goneG && goneG.disabledSeen ? ' was first seen disabled in Google Admin on ' + localDay_(goneG.disabledSeen) + '.' : ' is disabled in Google Admin.'),
              useLine(d.serial, latest) ? useLine(d.serial, latest).replace(' used ', ' used spare ') : nameOf(latest) + ' used spare ' + d.serial + ' on ' + c.activeDays + ' recorded active days.'] });
      } else if (d.role === 'spare' && Audit.usageOn(usageSwitches, 'spare', d.school, 'spare') && spareDays(d.serial, c) >= on.spare.n && byEmail[latest] && !techs[latest]) {
        add('spare', d, 'Spare ' + d.serial + ' has been used on ' + spareDays(d.serial, c) + ' days, last by ' + who(latest) + '.',
          giveable(latest) ? [{ label: 'Assign to ' + nameOf(latest), past: 'Assigned to ' + nameOf(latest).split(' ')[0], fn: 'assignDevice', args: [d.serial, latest] }] : [],
          { other: latest });
      }
      var idleSince = d.role === 'assigned' && on.idle ? idleFrom_(c.lastActive, d.serial) : '';
      if (d.role === 'assigned' && on.idle && (!idleSince || Audit.weekdays(idleSince, today, d.school) >= on.idle.n)) {
        add('idle', d, d.serial + ' (' + who(d.person) + ') ' + (c.lastActive ? 'was last active ' + c.lastActive + ', ' + Audit.weekdays(c.lastActive, today, d.school) + ' ' + Audit.dayWord(c.lastActive, today, d.school) + ' ago.' :
          'has no active day in Google Admin' + (idleSince ? ' in the ' + Audit.weekdays(idleSince, today, d.school) + ' ' + Audit.dayWord(idleSince, today, d.school) + ' since ' + Audit.sinceWhy_(idleSince, quietEnd) : '') + '.'), []);
      }
    });

    // m4: one finding for each renamed address (all it holds goes in one join).
    Object.keys(renamed).sort().forEach(function (k) {
      var r = renamed[k], m = r.match, f = r.former, cands = m.accounts.slice(0, 3);
      var holds = [r.held.devices.length ? r.held.devices.length + ' device' + (r.held.devices.length === 1 ? '' : 's') : '', r.held.flags.length ? r.held.flags.length + ' flag' + (r.held.flags.length === 1 ? '' : 's') : '',
        r.held.hides.length ? r.held.hides.length + ' hidden exception' + (r.held.hides.length === 1 ? '' : 's') : ''].filter(Boolean).join(', ');
      var evidence = m.kind === 'google' ? 'Google Admin reports the same account (the same Google id) under ' + cands[0].email + '.'
        : m.kind === 'number' ? 'Same student number as ' + cands.map(function (a) { return a.email; }).join(', ') + '. Google does not say it is the same account: check before joining.'
        : 'Only the name and school match (no id does): this may be two different people with one name. Check before joining.';
      add('renamed', { serial: r.held.devices.length ? r.held.devices[0].serial : '', person: k, school: r.held.devices.length ? r.held.devices[0].school : f.school }, ((f.firstName + ' ' + f.lastName).trim() || 'A former user') + ' (' + k + ') is no longer in the user list, and ' + (cands.length === 1 ? 'one account looks like the same person: ' + cands[0].email : cands.length + ' accounts could be them') + '. It still holds ' + holds + '. ' + evidence,
        cands.map(function (a) { return { label: 'Same person: move everything to ' + a.email, past: 'Joined', fn: 'joinPeople', args: [k, a.email] }; }),
        { id: 'renamed:' + k, other: cands[0].email, chipSerials: r.held.devices.map(function (x) { return x.serial; }), facts: 'Joining moves the devices (and their annotated user text in Google Admin), flags and hidden exceptions in one transaction. It cannot be undone: the old address is gone from Google, so nothing can go back to it. Check that both are the same person first.' });
    });

    // m3: a person added by hand (rule 96) whose number or name now matches a Google account. Never joined by itself.
    var manualHides = peopleRows.some(Core.isManual) ? Store.read('Audit_Hidden') : [];
    peopleRows.filter(function (q) { return Core.isManual(q); }).forEach(function (mp) {
      var m = ManualUsers.match_(mp, accountsNow);
      if (!m) return;
      var held = ManualUsers.holds_(mp.email, devices, undefined, manualHides), cands = m.accounts.slice(0, 3);
      var parts = [held.devices.length ? held.devices.length + ' device' + (held.devices.length === 1 ? '' : 's') : '', held.flags.length ? held.flags.length + ' flag' + (held.flags.length === 1 ? '' : 's') : '',
        held.hides.length ? held.hides.length + ' hidden exception' + (held.hides.length === 1 ? '' : 's') : ''].filter(Boolean);
      var why = m.kind === 'number' ? 'the same student number' : m.kind === 'google' ? 'the same Google id' : 'the same name at ' + (mp.school || 'the same school') + ' (no number matches: check it is the same person)';
      var fixes = parts.length ? cands.map(function (a) { return { label: 'Same person: move their ' + parts.join(', ') + ' to ' + a.email, past: 'Joined', fn: 'joinPeople', args: [mp.email, a.email] }; }) :
        [{ label: 'Remove the manual row (an admin does this)', past: 'Removed', fn: 'removeManualUser', args: [mp.email] }];
      add('sameAsManual', { serial: held.devices.length ? held.devices[0].serial : '', person: mp.email, school: held.devices.length ? held.devices[0].school : mp.school }, nameOf(mp.email) + ' was added by hand (' + mp.email + '), and now ' + (cands.length === 1 ? 'a Google account has ' + why + ': ' + cands[0].email : cands.length + ' Google accounts have ' + why + ': ' + cands.map(function (a) { return a.email; }).join(', ')) +
        '. ' + (parts.length ? 'The manual person still holds ' + parts.join(', ') + '.' : 'Nothing is left on the manual row.'),
        fixes, { id: 'sameAsManual:' + mp.email, other: cands[0].email, chipSerials: held.devices.map(function (x) { return x.serial; }), facts: parts.length ? 'Joining moves them to the account in one transaction; one Undo puts them back. The manual row stays until an admin removes it.' : '' });
    });

    // Rule 85: a class with no class-year OU at any school is one finding for the class and school, with every device in it.
    Object.keys(unclearClass).sort().forEach(function (k) {
      var u = unclearClass[k], sers = u.list.map(function (x) { return x.serial; }).sort();
      add('unclearSchool', { serial: '', person: '', school: u.school }, sers.length + ' device' + (sers.length === 1 ? '' : 's') + ' at ' + u.school + (sers.length === 1 ? ' belongs' : ' belong') +
        ' to students of the class of ' + (u.cy || '(unknown)') + ', which has no class-year OU at any school, so the tool cannot tell which school ' + (sers.length === 1 ? 'it' : 'they') +
        ' should belong to. Look at ' + (sers.length === 1 ? 'it' : 'them') + ' by hand; hide this for a retained class.', [],
        { id: 'unclearSchool:' + (u.cy || 'unknown') + ':' + u.school, devices: sers,
          facts: sers.slice(0, 8).join(', ') + (sers.length > 8 ? '; and ' + (sers.length - 8) + ' more' : '') });
    });

    // T13 answer 2 (5 days) and round 34: a student with no assigned device who
    // has signed in on N days of the usage history, so is here and borrowing.
    // Grades that never get their own device (T27) never sign in on one, so stay quiet.
    if (on.nodevice) {
      var daysOf = {}, useOf = {}, latestOf = {};
      usage.forEach(function (u) {
        (daysOf[u.user] = daysOf[u.user] || {})[u.date] = true;
        if (!latestOf[u.user] || u.date > latestOf[u.user].date) latestOf[u.user] = u;
        var m = useOf[u.user] = useOf[u.user] || {};
        m[u.serial] = (m[u.serial] || 0) + 1;
      });
      var bySerialD = Views.byKey(devices, 'serial');
      googlePeople.forEach(function (p) {
        if (p.role !== 'student' || Core.hasLeft(p) || assignedTo[p.email] || techs[p.email]) return;
        if (!Audit.getsDevice(p)) return;
        var n = Object.keys(daysOf[p.email] || {}).length;
        if (n < on.nodevice.n) return;
        var most = Object.keys(useOf[p.email]).sort(function (a, b) { return useOf[p.email][b] - useOf[p.email][a]; })[0];
        var md = bySerialD[most];
        var free = md && md.role !== 'assigned';
        var fixes = [];
        if (free) fixes.push({ label: 'Give ' + most + ' to ' + nameOf(p.email), past: 'Given to ' + nameOf(p.email).split(' ')[0], fn: 'assignDevice', args: [most, p.email] });
        fixes.push({ label: free ? 'Assign another…' : 'Assign…', past: 'Assigned', fn: 'assignDevice', args: ['', p.email], pick: { school: p.school, name: nameOf(p.email) } });
        var latestRow = latestOf[p.email];
        add('nodevice', { person: p.email, school: p.school }, who(p.email) + ' has no assigned device but signed in on ' + n + ' days of the last ' + Copies.USAGE_DAYS + '.', fixes,
          { id: 'nodevice:' + p.email, facts: 'Used ' + most + (md ? ' (' + Audit.roleText(md) + (md.person ? ', ' + who(md.person) + '’s' : '') + ')' : ' (not in the record)') + ' most: ' + useOf[p.email][most] + ' days.',
            chipSerials: [most], evidence: ['Signed in on ' + n + ' of the last ' + Copies.USAGE_DAYS + ' days; the latest was on ' + latestRow.date + ', on ' + latestRow.serial + '.'] });
      });
    }

    Object.keys(assignedTo).forEach(function (email) {
      var list = assignedTo[email];
      var p = byEmail[email];
      if (list.length < 2 || !p || p.role === 'staff') return;
      add('several', { person: email, school: p.school }, who(email) + ' has ' + list.length + ' assigned devices: ' + list.map(function (x) { return x.serial; }).join(', ') + '.',
        [], { devices: list.map(function (x) { return x.serial; }) });
    });
    Object.keys(bySchoolNumber).forEach(function (k) {
      var list = bySchoolNumber[k];
      if (list.length < 2) return;
      add('number', { serial: list[0].serial, school: list[0].school }, list[0].number + ' at ' + list[0].school + ' is on ' + list.length + ' devices: ' + list.map(function (x) { return x.serial; }).join(', ') + '.',
        [], { id: 'number:' + k, devices: list.map(function (x) { return x.serial; }) });
    });

    Audit.swaps(devices, Store.read('Usage'), today, on, byEmail, techs).forEach(function (s) {
      var a = s.device, b = s.uses;
      if (s.pair) {
        if (a.serial > b.serial) return; // one finding per pair
        add('swap', a, 'Simple swap: ' + nameOf(a.person) + ' and ' + nameOf(b.person) + ' use each other’s Chromebooks.',
          [{ label: 'Swap both to their apparent users', past: 'Swapped', fn: 'swapDevices', args: [a.serial, b.serial], serials: [a.serial, b.serial] }],
          { id: 'swap:' + a.serial + '+' + b.serial, devices: [a.serial, b.serial], other: b.person, persons: [a.person, b.person], link: '⇄',
            evidence: [useLine(a.serial, b.person, a.person), useLine(b.serial, a.person, b.person)].filter(String) });
        return;
      }
      if (s.ring) {
        var ring = s.ring.map(function (r) { return r.device.serial; }).sort();
        if (b.serial !== ring[0]) return; // one finding per triangle; it replaces the three wrong-device findings
        var moves = s.ring.map(function (r) { return { serial: r.device.serial, person: r.user }; });
        var owners = s.ring.map(function (r) { return nameOf(r.device.person); });
        var ownerEmails = s.ring.map(function (r) { return r.device.person; });
        add('swap', b, 'Triangle swap: ' + owners.slice(0, -1).join(', ') + ' and ' + owners[owners.length - 1] + ' use each other’s Chromebooks in a ring.',
          [{ label: 'Swap all three to their apparent users', past: 'Swapped', fn: 'triangleSwap', args: [moves, {}], serials: ring }],
          { id: 'swap:' + ring.join('+'), devices: ring, persons: ownerEmails, link: '→', chipSerials: s.ring.map(function (r) { return r.device.serial; }),
            evidence: s.ring.map(function (r) { return useLine(r.device.serial, r.user, r.device.person); }).filter(String) });
        return;
      }
      var ownSers = s.own.map(function (d) { return d.serial; });
      add('wrong', { serial: b.serial, person: s.email, school: b.school },
        nameOf(s.email) + ' has ' + (b.person ? nameOf(b.person) + '’s' : 'someone else’s') + ' Chromebook' + (s.cycle > 2 ? ' (part of a ' + s.cycle + '-way swap)' : '') + '.',
        giveable(s.email) ? [{ label: 'Assign ' + b.serial + ' to ' + first(s.email) + ', its apparent user' + (ownSers.length ? ' (' + ownSers.join(', ') + (ownSers.length === 1 ? ' becomes a spare)' : ' become spares)') : ''),
          past: 'Assigned to ' + first(s.email), fn: 'assignDevice', args: [b.serial, s.email, { others: 'spare' }], serials: [b.serial].concat(ownSers) }] : [],
        { id: 'wrong:' + s.email, other: b.person,
          evidence: [useLine(b.serial, s.email, b.person)].concat(s.own.length ? s.own.map(function (o) {
            return 'Their own ' + o.serial + (lastDay(o.serial) ? ' was last active ' + lastDay(o.serial) + '.' : ' has no recorded active day.');
          }) : ['They have no device of their own.']).filter(String),
          facts: b.person ? 'Assigned user ' + who(b.person) + ': ' +
          (byEmail[b.person] && byEmail[b.person].suspended === 'yes' ? 'Google account suspended; ' : '') +
          (lastUse[b.person] ? 'last used ' + (lastUse[b.person].serial === b.serial ? 'this device' : lastUse[b.person].serial) + ' on ' + lastUse[b.person].date : 'no recorded use in ' + Copies.USAGE_DAYS + ' days') + '.' : undefined });
    });

    devices.forEach(function (d) {
      var w = pdq[d.serial];
      if (!w || d.role !== 'assigned' || !d.person || !w.lastUser || /,/.test(w.lastUser) || pdqQuiet(d.serial, 'pdqUser', d.school)) return;
      var other = staffByUser[w.lastUser];
      if (!other || other === d.person || !byEmail[d.person] || byEmail[d.person].role !== 'staff') return;
      add('pdqUser', d, w.hostname + ' (' + d.serial + ') was last used by ' + who(other) + '; the record says ' + who(d.person) + '.',
        giveable(other) ? [{ label: 'Assign to ' + nameOf(other), past: 'Assigned to ' + nameOf(other).split(' ')[0], fn: 'assignDevice', args: [d.serial, other] }] : [], { other: other });
    });

    // T16: the hostname's surname and school prefix, as checks (the record wins).
    var staffByLast = {};
    googlePeople.forEach(function (p) {
      if (p.role !== 'staff' || Core.hasLeft(p)) return;
      var k = Audit.letters(p.lastName);
      (staffByLast[k] = staffByLast[k] || []).push(p.email);
    });
    // The one staff member whose surname the hostname carries, or null when none or several do (rule 66).
    var staffNamed = function (host) {
      var found = Object.keys(staffByLast).filter(function (k) { return k.length >= 3 && Audit.nameMatches(host, k) === true; })
        .reduce(function (a, k) { return a.concat(staffByLast[k]); }, []);
      return found.length === 1 ? found[0] : null;
    };
    var pdqUserDone = {};
    out.forEach(function (f) { if (f.check === 'pdqUser') pdqUserDone[f.serial] = true; });
    devices.forEach(function (d) {
      var w = pdq[d.serial];
      if (!w || !w.hostname) return;
      var pre = Core.hostSchool(w.hostname); // the school whose hostname prefix (Management → Schools) the name starts with
      if (pre && pre !== d.school) {
        add('pdqSchool', d, w.hostname + ' (' + d.serial + ') is named for ' + pre + ', but the record has it at ' + d.school + '.',
          [{ label: 'Move it to ' + pre + ' in the record', past: 'Moved', fn: 'editDevice', args: [d.serial, { school: pre }, {}] }], { id: 'pdqSchool:' + d.serial });
      }
      if (pdqQuiet(d.serial, 'pdqName', d.school)) return; // T73: PDQ's name has not caught up with the assign or unassign yet
      var tok = Audit.hostSurname(w.hostname);
      var cands = Object.keys(staffByLast).filter(function (k) { return k.length >= 3 && Audit.nameMatches(w.hostname, k) === true; })
        .reduce(function (a, k) { return a.concat(staffByLast[k]); }, []);
      // A spare, loaner or shared device named for one staff member: probably a
      // laptop handed back without a rename (Windows names change only on the device).
      if (d.role !== 'assigned') {
        if (cands.length === 1 && !/LOANER|SPARE|SUB|LAB|LIB/.test(tok)) {
          add('pdqName', d, w.hostname + ' (' + d.serial + ') is a ' + Audit.roleText(d) + ' but is named for ' + who(cands[0]) + '. Rename it on the device, or assign it.',
            [{ label: 'Assign to ' + nameOf(cands[0]), past: 'Assigned to ' + nameOf(cands[0]).split(' ')[0], fn: 'assignDevice', args: [d.serial, cands[0]] }],
            { id: 'pdqName:' + d.serial, other: cands[0] });
        }
        return;
      }
      var p = byEmail[d.person];
      if (!p || Core.isManual(p) || pdqUserDone[d.serial] || Audit.nameMatches(w.hostname, p.lastName) !== false) return;
      // Nobody else has that surname and PDQ's last user is the assignee: an old or changed name.
      if (!cands.length && w.lastUser && w.lastUser === String(d.person).split('@')[0]) {
        add('pdqName', d, w.hostname + ' (' + d.serial + ') is assigned to ' + who(d.person) + ' and PDQ\'s last user is them too, but its name says ' + tok +
          ': probably an old or changed name. Rename it on the device.', [], { id: 'pdqName:' + d.serial });
        return;
      }
      add('pdqName', d, w.hostname + ' (' + d.serial + ') is assigned to ' + who(d.person) + ', but its name says ' + tok + '.',
        cands.length === 1 ? [{ label: 'Assign to ' + nameOf(cands[0]), past: 'Assigned to ' + nameOf(cands[0]).split(' ')[0], fn: 'assignDevice', args: [d.serial, cands[0]] }] : [],
        { id: 'pdqName:' + d.serial, other: cands.length === 1 ? cands[0] : undefined });
    });

    // Rule 88: a spare whose name carries one staff member's surname is asked about once, by the pdqName finding (which offers to assign it),
    // not also by "Spare in PDQ: deliberate?".
    var namedSpare = {};
    out.forEach(function (f) { if (f.check === 'pdqName') namedSpare[f.serial] = true; });
    out = out.filter(function (f) { return !(f.check === 'spareInPdq' && namedSpare[f.serial]); });

    Object.keys(pdq).forEach(function (serial) {
      var w = pdq[serial];
      if (inRecord[serial] || deleted[serial]) return;
      var s = Core.hostSchool(w.hostname || '');
      var known = !!s;
      var rn = Audit.roleName(w.hostname); // rule 75: a name like NPS7420-SubLnr3 says the role and the number
      var rnNote = rn ? 'Its name says ' + rn.role + (rn.number ? ' ' + rn.number : '') + (rn.number && !Plan.numbered(rn.role) ? ' (a ' + rn.role + ' holds no number in the record, so the ' + rn.number + ' goes in the device’s Name)' : '') + '.' : '';
      add('pdqMissing', { serial: serial, school: known ? s : '' }, w.hostname + ' (' + serial + ', ' + (w.model || 'Windows') + ') is in PDQ but not in the record' +
        (w.lastUser ? '; last used by ' + w.lastUser : '') + '.' + (rnNote ? ' ' + rnNote : ''),
        // no school in its name (T73): the dialog asks for the school too
        (known && staffNamed(w.hostname) ? [{ label: 'Add and assign to ' + nameOf(staffNamed(w.hostname)), past: 'Added', fn: 'addDevice',
          args: [{ serial: serial, school: s, model: w.model, role: 'assigned', person: staffNamed(w.hostname) }] }] : []).concat(
        [Object.assign({ label: 'Add ' + serial + ' as…', past: 'Added', fn: 'addDevice', ask: 'fill', need: (known ? [] : ['school']).concat(['role', 'room']), noRoles: ['spare', 'assigned'],
          // A role that holds no number in the record (a sub or staff loaner) keeps the name's number in the device's Name (D15), so SubLnr3 is not lost.
          roomNeeded: Core.isDesktopChassis(w.chassis), args: [Object.assign({ serial: serial, model: w.model }, known ? { school: s } : {}, rn && rn.number && rn.role !== 'spare' && !Plan.numbered(rn.role) ? { name: rn.number } : {})] },
          rn && rn.role !== 'spare' ? { role: rn.role, number: Plan.numbered(rn.role) ? rn.number : undefined } : {})]));
    });
    Object.keys(g).forEach(function (serial) {
      var c = g[serial];
      if (inRecord[serial] || deleted[serial] || c.status === 'DEPROVISIONED') return;
      var s = Core.schoolOfOu(c.orgUnit);
      var known = !!s;
      add('missing', { serial: serial, school: known ? s : '' }, serial + ' is in Google Admin but not in the record.',
        known ? [{ label: 'Add ' + serial + '…', past: 'Added', fn: 'addDevice', ask: 'google', args: [{ serial: serial, school: s, role: 'spare', model: c.model }] }]
          : [{ label: 'Add ' + serial + ' as a spare…', past: 'Added', fn: 'addDevice', ask: 'fill', need: ['school'], args: [{ serial: serial, role: 'spare', model: c.model }] }],
        { evidence: [c.latestUser && c.lastActive ? nameOf(c.latestUser) + ' signed in to it on ' + c.lastActive + '.' : 'No one has signed in to it.'] });
    });
    // Register: a failed or old nightly copy makes every finding from it suspect.
    if (on.copyOld) {
      Copies.NAMES.forEach(function (n) {
        var s = Copies.status(n);
        if (s.state === 'running' || (s.state !== 'failed' && s.state !== 'held' && !s.stale)) return;
        var last = s.lastGood ? s.lastGood.slice(0, 16).replace('T', ' ') : '';
        add('copyOld', { serial: '', person: '', school: school }, 'The ' + s.label + ' copy ' +
          (s.state === 'failed' ? 'failed' + (last ? '; the last good copy is from ' + last : ' and has never worked')
            : s.state === 'held' ? 'kept its old data because the answer was smaller than it should be' + (last ? '; the last good copy is from ' + last : '')
            : last ? 'is out of date: the last good copy is from ' + last : 'has never run') +
          '. Findings that use it may be out of date.', [],
          { id: 'copyOld:' + n, facts: (s.error ? s.error + '. ' : '') + (s.held ? s.held + ' ' : '') + 'An admin presses Run now for it on Management → Status.' });
      });
    }

    // Review 4, M3: an OU the Schools tab names that Google Admin's OU list (the last OU copy) does not hold. One finding for each OU.
    if (on.schoolOu) {
      Schools.ouCheck().problems.forEach(function (p) {
        add('schoolOu', { serial: '', person: '', school: p.code }, p.text, [],
          { id: 'schoolOu:' + p.code + ':' + p.label.toLowerCase().replace(/[^a-z0-9]+/g, '-'), facts: 'An admin fixes it in Management → Schools (\u201cCheck the OUs now\u201d there reads Google Admin\u2019s OU list again). Until then a write that moves a device to it is refused by Google Admin.' });
      });
    }

    // Register: one student is the recent user of a library loaner and a repair loaner.
    if (on.twoLoaners) {
      var loansOf = {};
      devices.forEach(function (d) {
        if (d.role !== 'library loaner' && d.role !== 'repair loaner') return;
        var c = g[d.serial];
        var u = c && c.latestUser && c.lastActive && days(c.lastActive, today) <= 7 ? c.latestUser : '';
        if (u && byEmail[u] && byEmail[u].role === 'student') (loansOf[u] = loansOf[u] || {})[d.role] = d;
      });
      Object.keys(loansOf).forEach(function (u) {
        var l = loansOf[u];
        if (!l['library loaner'] || !l['repair loaner']) return;
        add('twoLoaners', { person: u, school: byEmail[u].school }, who(u) + ' used two loaners this week: ' + Audit.roleText(l['library loaner']) + ' ' + l['library loaner'].serial +
          ' and ' + Audit.roleText(l['repair loaner']) + ' ' + l['repair loaner'].serial + '.', [],
          { id: 'twoLoaners:' + u, devices: [l['library loaner'].serial, l['repair loaner'].serial] });
      });
    }

    // Register: a deleted lost device that Meraki saw after the deletion.
    Object.keys(deleted).forEach(function (serial) {
      var a = deleted[serial], mk = meraki[serial];
      if (inRecord[serial] || !Actions.lostWatch(a.reason) || !mk || !mk.lastSeen || mk.lastSeen <= String(a.deleted)) return;
      // Rule 59: lost and other reasons, also from a bulk delete; the reason shows on the row.
      add('lostOnline', { serial: serial, school: a.school }, (Actions.reasonKind(a.reason) === 'lost' ? 'Lost device ' : 'Deleted device ') + serial + ' (deleted ' + localDay_(a.deleted) + ', ' + a.reason + ') was on the ' + mk.network + ' network on ' +
        mk.lastSeen.slice(0, 16).replace('T', ' ') + (mk.ap ? ', near ' + mk.ap : '') + '.',
        // Found again: Undelete brings it back as a bare spare (rule 9), the way Undo of the delete would.
        [{ label: 'Found: Undelete', past: 'Undeleted', fn: 'undeleteDevice', args: [serial, {}] }], { facts: 'Meraki: ' + (mk.ssid || 'wired') + ', MAC ' + mk.mac });
    });

    // Register: a GAdmin write saved as refused or unknown that Google Admin still lacks.
    if (on.earlierChange) {
      var notLanded = {};
      Object.keys(lastW).forEach(function (k) {
        var r = lastW[k], c = g[r.serial];
        if ((r.result !== 'refused' && r.result !== 'unknown') || !inRecord[r.serial] || isQueued(r.serial, r.field) || !c) return;
        if (String(c[Actions.COPY_FIELD[r.field]] || '') === String(r['new'] || '')) return; // it landed after all
        (notLanded[r.serial] = notLanded[r.serial] || []).push(r);
      });
      Object.keys(notLanded).forEach(function (serial) {
        add('earlierChange', inRecord[serial], 'An earlier change to ' + serial + ' may not have reached Google Admin: ' + notLanded[serial].map(function (r) {
          return Audit.FIELD_NAMES[r.field] + ' (' + r.result + ', ' + localDay_(r.when) + ')';
        }).join(', ') + '. Google Admin still has another value.',
          [{ label: 'Write the record to Google Admin', past: 'Written', fn: 'resyncDevice', args: [serial, { fields: notLanded[serial].map(function (r) { return r.field; }) }] }], { id: 'earlierChange:' + serial });
      });
    }

    // Register: people with a device who stopped signing in; IIQ gaps; retained students.
    if (on.lastLogin) {
      Object.keys(assignedTo).forEach(function (email) {
        var p = byEmail[email];
        if (!p || Core.hasLeft(p) || techs[email] || !p.lastLogin) return;
        var k = Audit.weekdays(localDay_(p.lastLogin), today, p.school);
        if (k < on.lastLogin.n) return;
        add('lastLogin', { person: email, school: p.school }, who(email) + ' has not signed in to Google since ' + localDay_(p.lastLogin) + ' (' + k + ' ' + Audit.dayWord(localDay_(p.lastLogin), today, p.school) + ') but still has ' +
          assignedTo[email].map(function (d) { return d.serial; }).join(', ') + '. Their account is not suspended, so the tool does not count them as having left: ask whether the device is still in use.', [],
          { id: 'lastLogin:' + email, devices: assignedTo[email].map(function (d) { return d.serial; }) });
      });
    }
    var iiqOn = googlePeople.some(function (p) { return p.inIiq === 'yes'; });
    var iiqGaps = {};
    var idLength = function (p) { // the District settings' digits for this person's kind of ID
      var key = p.role === 'student' ? 'studentDigits' : 'staffDigits';
      return p.secondId && !District.fits(key, p.secondId) ? String(p.secondId).length + '-digit ' + (p.role === 'student' ? 'number' : 'staff ID') + ', not ' + District.get().values[key] : '';
    };
    googlePeople.forEach(function (p) {
      if (iiqOn && p.role === 'staff' && !Core.hasLeft(p) && p.inIiq === 'yes' && idLength(p)) {
        (iiqGaps[p.school || ''] = iiqGaps[p.school || ''] || []).push(p);
      }
      if (p.role !== 'student' || Core.hasLeft(p) || techs[p.email]) return;
      var ouCy = (/\/(\d{4})$/.exec(p.orgUnit || '') || [])[1], emCy = Core.classYearFromEmail(p.email);
      if (ouCy && emCy && Number(ouCy) !== emCy) {
        add('retained', { person: p.email, school: p.school }, who(p.email) + '’s email ends in ' + String(emCy).slice(2) + ', but their class year is ' + ouCy +
          '. Nothing is wrong: the tool goes by grade, never the email.', [], { id: 'retained:' + p.email, facts: '' });
      }
      if (!iiqOn) return;
      if (p.inIiq !== 'yes') {
        add('noIiq', { person: p.email, school: p.school }, who(p.email) + ' is in Google Admin, but IIQ has no record for them, so the tool has no student number' +
          (p.gradeSource === 'guessed' ? ' and guesses the grade from the email' : '') + '. New accounts show up here for a day or two.', [], { id: 'noIiq:' + p.email, facts: '' });
      } else if (p.gradeSource !== 'IIQ' || p.schoolSource !== 'IIQ' || !p.secondId || idLength(p)) {
        (iiqGaps[p.school || ''] = iiqGaps[p.school || ''] || []).push(p);
      }
    });
    var iiqOnly = {};
    Store.read('IIQ_Only').forEach(function (u) { (iiqOnly[u.school || ''] = iiqOnly[u.school || ''] || []).push(u); });
    Object.keys(iiqOnly).forEach(function (s) {
      var list = iiqOnly[s];
      add('iiqOnly', { serial: '', person: '', school: s }, list.length + ' active student' + (list.length === 1 ? '' : 's') + (s ? ' at ' + s : '') + ' in IIQ ha' +
        (list.length === 1 ? 's' : 've') + ' no Google account: new and not created yet, or the email in IIQ is wrong.', [], { id: 'iiqOnly:' + (s || 'none'),
          facts: list.slice(0, 8).map(function (u) { return (u.firstName + ' ' + u.lastName).trim() + ' (' + u.email + (u.grade ? ', grade ' + u.grade : '') + ')'; }).join('; ') + (list.length > 8 ? '; and ' + (list.length - 8) + ' more' : '') });
    });
    Object.keys(iiqGaps).forEach(function (s) {
      var list = iiqGaps[s];
      add('iiqMissing', { serial: '', person: '', school: s }, 'IIQ is missing a grade, school or ID number, or has an ID of the wrong length, for ' + list.length + ' ' + (list.length === 1 ? 'person' : 'people') +
        (s ? ' at ' + s : '') + '. The tool uses its guesses for a missing grade or school, marked as guessed.', [], { id: 'iiqMissing:' + (s || 'none'), facts: list.slice(0, 8).map(function (p) {
          var student = p.role === 'student';
          return nameOf(p.email) + ' (' + [student && p.gradeSource !== 'IIQ' ? 'grade' : '', student && p.schoolSource !== 'IIQ' ? 'school' : '', !p.secondId ? 'number' : '', idLength(p)].filter(String).join(', ') + ')';
        }).join('; ') + (list.length > 8 ? '; and ' + (list.length - 8) + ' more' : '') });
    });

    // Rule 85: a class year whose OU sits under two schools is one top-level finding, outside the quiet window (the summer switching
    // is when a class moves from one school to the next). It probably belongs to the higher school, the one later in Management → Schools.
    if (on.classYearTwoSchools && !quiet && classSchools) {
      var order = Core.getSchools().map(function (x) { return x.code; });
      var ouByYear = {};
      Object.keys(ouPaths).forEach(function (path) {
        var hit = Core.classYearOu(path);
        if (hit) (ouByYear[hit.classYear] = ouByYear[hit.classYear] || []).push({ path: path, school: hit.school });
      });
      Object.keys(classSchools).sort().filter(function (cy) { return classSchools[cy].length > 1; }).forEach(function (cy) {
        var holders = classSchools[cy].slice().sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); });
        var owner = holders[holders.length - 1];
        var lines = ouByYear[cy].sort(function (a, b) { return order.indexOf(a.school) - order.indexOf(b.school); }).map(function (o) {
          var nDev = Object.keys(g).filter(function (s) { return g[s].orgUnit === o.path; }).length;
          var nPeople = peopleRows.filter(function (p) { return p.orgUnit === o.path && !Core.hasLeft(p); }).length;
          return Audit.ou(o.path) + ': ' + nDev + ' device' + (nDev === 1 ? '' : 's') + ' in Google Admin, ' + nPeople + ' student' + (nPeople === 1 ? '' : 's') + '.';
        });
        add('classYearTwoSchools', { serial: '', person: '', school: '' }, 'The class of ' + cy + ' has an OU at ' + holders.slice(0, -1).join(', ') + ' and ' + owner + ' in Google Admin. It probably belongs to ' + owner + ', the higher school.',
          [{ label: 'Fix it in Google Admin…', manual: 'Google Admin is the only place to fix this (’Gansett creates and moves no OU). Move the class of ' + cy + '\u2019s students and Chromebooks into one school\u2019s Students OU (probably ' + owner +
            ') and delete the other, empty OU. Until then the tool cannot tell which school each of their devices belongs to, and each device shows its own "class year is at two schools" Check. ' +
            'This finding goes away after the next nightly Google Admin copy.' }],
          { id: 'classYearTwoSchools:' + cy, evidence: lines, facts: 'Which school: the later in Management → Schools counts as higher (' + order.join(', ') + ').' });
      });
    }

    // Summer checklist (T62, rule 47): once the quiet window has ended, each of the four steps (the incoming
    // class's OU, moved-up classes at their new school, the graduated class cleared, graduated accounts
    // deactivated) that is still not true is one finding, unless an admin skipped it this year in
    // Management → Rollover. Findings only: the tool never creates OUs or deactivates accounts.
    if (on.summer && classSchools) { // the write steps are listed from the day the summer opens (m5); Rollover.findings leaves the others until it has ended
      Rollover.findings(today, District.get().values, Object.keys(ouPaths), peopleRows, devices, Store.read('GAdmin_Copy'), Store.read('Audit_Hidden'), Store.read('Former_People'), on.batchSchool ? on.batchSchool.n : Infinity).forEach(function (s) {
        add('summer', { serial: '', person: '', school: s.school }, s.text, [], { id: s.id, facts: s.facts });
      });
    }

    // Rule 92: the school calendar step (step 0) of the summer checklist was skipped, and no calendar covers the coming school year yet.
    // One finding for the whole district (not one per school); the fix opens the School calendar page. It ends when a calendar for that
    // school year is saved or the skip is cleared. An open step (not chosen) raises nothing; Hide works like for any finding.
    if (on.calendarSkipped) {
      var skippedStep = Calendar.skipped(today, District.get().values);
      if (skippedStep) {
        add('calendarSkipped', { serial: '', person: '', school: '' }, 'The school calendar step of the summer rollover was skipped. School-day counts use weekdays and the quiet window dates from District settings until a calendar is loaded.',
          [{ label: 'Open the school calendar', open: 'calendar' }],
          { id: 'calendarSkipped:' + skippedStep.schoolYear, districtWide: true, facts: 'Skipped for ' + skippedStep.schoolYear + ' by ' + nameOf(skippedStep.tech) + ' on ' + localDay_(skippedStep.when) +
            '. Saving a calendar for ' + skippedStep.schoolYear + ' on the School calendar page, or Clear my choice on the step, ends this finding.' });
      }
    }

    // Register: one serial on more than one Google Admin or PDQ record.
    [[g, 'Google Admin'], [pdq, 'PDQ']].forEach(function (t) {
      Object.keys(t[0]).forEach(function (serial) {
        var n = Number(t[0][serial].dupes || 0);
        if (n < 2) return;
        add('dupSerial', { serial: serial, school: inRecord[serial] ? inRecord[serial].school : '' }, serial + ' is on ' + n + ' records in ' + t[1] +
          ', so the tool cannot tell which one is the device. Until one is removed there, the copy keeps the last one it read.', [],
          { id: 'dupSerial:' + (t[1] === 'PDQ' ? 'pdq' : 'gadmin') + ':' + serial });
      });
    });

    // Register: deleted from the record, but Google Admin still shows it as something other than DEPROVISIONED (rule 58): ACTIVE, or DISABLED
    // (every lost device is disabled first): the deprovision did not take, or it was enrolled again. Retry Google Admin runs the delete's
    // blank-then-deprovision again. A deprovisioned device that still names a user is no finding (rule 83): the delete deprovisions anyway and
    // the Log holds a note of what was left on it. A delete that still waits in the queue is Google Admin about to be written, not behind.
    var inQueue = {};
    Store.read('Waiting').forEach(function (w) { inQueue[w.serial] = true; });
    Object.keys(deleted).forEach(function (serial) {
      var a = deleted[serial], c = g[serial];
      if (inRecord[serial] || !c || inQueue[serial]) return;
      if (c.status && c.status !== 'DEPROVISIONED') {
        var when = serial + ' was deleted from the record on ' + localDay_(a.deleted) + ' (' + a.reason + ')';
        add('deletedActive', { serial: serial, school: a.school }, when + ', but Google Admin shows it ' + (c.status === 'ACTIVE' ? 'ACTIVE' : String(c.status).toLowerCase().replace(/_/g, ' ')) +
          ': the deprovision did not take, or it was enrolled again.',
          [{ label: 'Retry Google Admin', past: 'Retried', fn: 'resyncDevice', args: [serial] }]);
      }
    });

    // Register: a waiting write Google Admin refused three times (GAdminQueue.PARK_TRIES) is parked: nothing retries it by itself, and the
    // switch-off does not count it. The reason is the row's last error.
    if (on.parked) {
      var waitBy = {};
      Store.read('Waiting').forEach(function (w) { (waitBy[w.serial] = waitBy[w.serial] || []).push(w); });
      Object.keys(waitBy).forEach(function (serial) {
        if (!GAdminQueue.parked_(waitBy[serial])) return;
        var why = (waitBy[serial].filter(function (w) { return w.error; })[0] || {}).error || 'Google Admin did not take the write.';
        add('parked', inRecord[serial] || (deleted[serial] ? { serial: serial, school: deleted[serial].school } : { serial: serial }),
          'Google Admin keeps refusing a write for ' + serial + ': ' + why.replace(/\.$/, '') + '. It was tried ' + GAdminQueue.PARK_TRIES + ' times and is parked: nothing tries it again until someone does.',
          [{ label: 'Try again', past: 'Tried again', fn: 'retryGAdminWrite', args: [[serial]] }], { id: 'parked:' + serial });
      });
    }

    // Register: PDQ checks on the name, the last user and the serial.
    var byNumber = {};
    peopleRows.forEach(function (p) { if (p.secondId) byNumber[String(p.secondId)] = p.email; });
    devices.forEach(function (d) {
      var w = pdq[d.serial];
      if (!w || !w.hostname) return;
      // A factory name is one that starts with no school's prefix; with no prefix set anywhere nothing can be called one.
      if (Core.hasHostPrefixes() && !Core.hostSchool(w.hostname) && d.role !== 'server') {
        add('pdqFactory', d, w.hostname + ' (' + d.serial + ', ' + Audit.roleText(d) + ') still has a factory name with no school prefix. Rename it on the device.', [],
          { id: 'pdqFactory:' + d.serial });
      }
      var owner = byEmail[d.person];
      if (d.role !== 'assigned' || !owner || owner.role !== 'staff' || !w.lastUser) return;
      var first = String(w.lastUser).split(',')[0].trim();
      var looksStudent = District.fits('studentDigits', first);
      var student = looksStudent ? (byNumber[first] || '') : '';
      if (looksStudent || w.localUser === 'yes') {
        add('pdqStudent', d, w.hostname + ' (' + d.serial + ') is ' + who(d.person) + '’s laptop, but its last user was ' +
          (w.localUser === 'yes' ? 'a local account on the device (' + first + ')' : 'a student' + (student ? ', ' + who(student) : ' (' + first + ')')) + '.', [],
          { id: 'pdqStudent:' + d.serial, other: student || undefined });
      }
    });
    Object.keys(pdq).forEach(function (serial) {
      var w = pdq[serial], why = Audit.oddSerial(serial, w.model);
      if (!why) return;
      var d = inRecord[serial];
      add('pdqSerial', { serial: serial, school: d ? d.school : '' }, w.hostname + '’s serial in PDQ is "' + serial + '": ' + why +
        '. Everything is matched by serial, so this one cannot be matched. Type the real serial from its label into the record.', [], { id: 'pdqSerial:' + serial });
    });

    // Register "bulk-annotate": devices the tool never wrote, one list per school.
    Object.keys(neverWritten).forEach(function (s) {
      var list = neverWritten[s].sort(), first = list.slice(0, 100);
      add('annotate', { serial: '', person: '', school: s }, list.length + ' device' + (list.length === 1 ? '' : 's') + ' at ' + s + ' do' + (list.length === 1 ? 'es' : '') +
        ' not have the tool’s annotated user, location and Asset ID in Google Admin yet (most still hold the enrolling technician’s email or an older format).',
        [{ label: 'Write ' + (list.length > 100 ? 'the first 100' : list.length === 1 ? 'it' : 'all ' + list.length), past: 'Written', fn: 'resyncDevices', args: [first, { fields: ['annotatedUser', 'annotatedLocation', 'annotatedAssetId'] }], serials: first }],
        { id: 'annotate:' + s, devices: list });
    });

    // Register "unnumbered": one list per school (T20 settles NHS numbering).
    var unnumbered = {};
    devices.forEach(function (d) { if (d.role === 'library loaner' && !d.number) (unnumbered[d.school] = unnumbered[d.school] || []).push(d.serial); });
    Object.keys(unnumbered).forEach(function (s) {
      var list = unnumbered[s];
      add('unnumbered', { serial: '', person: '', school: s }, list.length + ' library loaner' + (list.length === 1 ? '' : 's') + ' at ' + s + ' ha' + (list.length === 1 ? 's' : 've') + ' no number.', [],
        { id: 'unnumbered:' + s, devices: list });
    });

    // Register "rooms off the list" (Rooms.js): a device keeps a room its school's list does not have (nothing is rewritten when a list
    // is made or changed), so Audit lists them, one finding for each school that has a list. A school with no list raises nothing.
    if (on.roomOffList) {
      var offList = Rooms.offList(devices);
      Object.keys(offList).forEach(function (s) {
        var groups = Object.keys(offList[s]).map(function (k) { return offList[s][k]; }).sort(function (a, b) { return Rooms.compare(a.room, b.room); });
        var list = [].concat.apply([], groups.map(function (g) { return g.serials; })).sort();
        add('roomOffList', { serial: '', person: '', school: s }, list.length + ' device' + (list.length === 1 ? '' : 's') + ' at ' + s + ' hold' + (list.length === 1 ? 's' : '') + ' a room that is not on ' + s + '’s list of rooms: ' +
          groups.slice(0, 8).map(function (g) { return g.room + ' (' + g.serials.length + ')'; }).join(', ') + (groups.length > 8 ? ', and ' + (groups.length - 8) + ' more' : '') +
          '. Nothing was changed on them. An admin can add the rooms to the list under Management → Rooms, or each device’s room can be changed to one on the list.', [],
          { id: 'roomOffList:' + s, devices: list });
      });
    }

    Audit.missingNumberFindings(devices).forEach(function (m) { add('missingNumbers', { serial: '', person: '', school: m.school }, m.text, [], { id: m.id, numbers: m.numbers }); });

    var typedEnd = Models.typedEnds();
    var devicesBySerial = Views.byKey(devices, 'serial');
    var past = devices.filter(function (d) {
      var c = g[d.serial];
      var end = c && (c.autoUpdate || typedEnd[Models.nameOf(d, c, null)]);
      return c && end && end < today && c.status !== 'DEPROVISIONED' && (!school || d.school === school);
    });
    if (past.length) {
      add('aue', { serial: '', person: '', school: school }, past.length + ' device' + (past.length === 1 ? ' is' : 's are') + ' past their auto update date.',
        [], { id: 'aue:' + (school || 'all'), devices: past.map(function (d) { return d.serial; }) });
    }

    // T09 round 24: a ChromeOS model Google gives no date for, until one is typed in Models.
    Models.list().forEach(function (m) {
      if (m.source !== 'Missing') return;
      var here = m.serials.filter(function (s) { var d = devicesBySerial[s]; return d && (!school || d.school === school); });
      if (!here.length) return;
      add('noAue', { serial: '', person: '', school: school }, m.model + ' has no auto update date (' + here.length + ' device' + (here.length === 1 ? '' : 's') +
        '). Google Admin gives none for it, as for ChromeOS Flex.',
        [{ label: 'Enter the date…', past: 'Saved', fn: 'saveModels', ask: 'month', model: m.model, args: [{}, {}] }],
        { id: 'noAue:' + m.model, devices: here, facts: 'Type the month support ends here, or an admin can in Management → Models. Flex: Dec of the year on Google\'s certified models list.' });
    });

    // Findings with one cause collapse into one batch finding (rule 48): the same class year
    // held at the same school that no longer holds it, N or more devices (the batchSchool flag).
    // Hidden findings stay out of the count. The batch Fix is one previewed transaction (Audit.runBatch).
    if (on.batchSchool) {
      var groups = {};
      out.forEach(function (f) { if (f.check === 'otherSchool' && !f.hidden && f.group) (groups[f.group.cy + ':' + f.group.from + ':' + f.group.to] = groups[f.group.cy + ':' + f.group.from + ':' + f.group.to] || []).push(f); });
      Object.keys(groups).forEach(function (key) {
        var list = groups[key];
        if (list.length < on.batchSchool.n) return;
        var gr = list[0].group, sers = list.map(function (f) { return f.serial; }), take = sers.slice(0, Bulk.MAX);
        out = out.filter(function (f) { return list.indexOf(f) < 0; });
        add('batchSchool', { serial: '', person: '', school: gr.from }, list.length + ' devices at ' + gr.from + ' belong to students in the class of ' + gr.cy + ', which Google Admin keeps at ' + gr.to + '. Move them all to ' + gr.to + ' in the record.',
          [{ label: 'Move ' + (take.length < sers.length ? 'the first ' + take.length : 'all ' + take.length) + ' to ' + gr.to + ' in the record…', past: 'Moved', fn: 'batchFix', args: ['batchSchool:' + key], serials: take, batch: { kind: 'move', from: gr.from, to: gr.to, count: sers.length, shown: take.length } }],
          { id: 'batchSchool:' + key, devices: sers, facts: list.slice(0, 8).map(function (f) { return f.serial + ' (' + nameOf(f.person) + ')'; }).join('; ') + (list.length > 8 ? '; and ' + (list.length - 8) + ' more' : '') });
      });
    }
    out.forEach(function (f) { delete f.group; });

    // T64: every finding with devices carries one chip per device (at most six; the lists for a whole school or model
    // carry none) and its evidence lines. The page draws them under the finding; nothing here changes a fix.
    var apparentNow = Audit.apparent(usage, today, Math.min(on.swap ? on.swap.n : 3, on.wrong ? on.wrong.n : 3), techs);
    var emailOfId = {};
    peopleRows.forEach(function (p) { if (p.secondId) emailOfId[String(p.secondId)] = p.email; });
    out.forEach(function (f) {
      var sers = (f.chipSerials || (f.devices && f.devices.length ? f.devices : f.serial ? [f.serial] : [])).slice();
      if (!f.chipSerials) f.fixes.forEach(function (x) { (x.serials || []).forEach(function (sn) { if (sn && sers.indexOf(sn) < 0) sers.push(sn); }); });
      f.chips = Audit.NO_CHIPS[f.check] || !sers.length || sers.length > 6 ? [] : sers.map(function (sn) {
        return Audit.chip(sn, f, { rec: inRecord[sn], g: g[sn], w: pdq[sn], mk: meraki[sn], deleted: deleted[sn], byEmail: byEmail, today: today, idleN: idleN,
          apparent: apparentNow[sn], staffByUser: staffByUser, emailOfId: emailOfId, who: who });
      });
      f.link = f.link || '';
      f.evidence = f.evidence || [];
      delete f.chipSerials;
    });

    // T73: a device in the record with no school gets a Set school… fix (the Fill in… of an incomplete device already asks for it).
    out.forEach(function (f) {
      var d = !f.school && f.serial && inRecord[f.serial];
      if (!d || d.school || f.fixes.some(function (x) { return x.fn === 'fillDevice' && (x.need || []).indexOf('school') >= 0; })) return;
      f.fixes.push({ label: 'Set school…', past: 'School set', fn: 'fillDevice', ask: 'fill', need: ['school'], args: [f.serial, {}, {}] });
    });
    var rank = { fix: 0, check: 1, info: 2 };
    // Fix, then Check, then Info; a class year in two schools (rule 85) leads its level, since it explains the per-device findings below it.
    var top = function (f) { return f.check === 'classYearTwoSchools' ? 1 : 0; };
    out.sort(function (a, b) { return rank[a.level] - rank[b.level] || top(b) - top(a) || (a.serial < b.serial ? -1 : 1); });
    var names = {};
    out.forEach(function (f) { [f.person, f.other].concat(f.persons || []).forEach(function (e) { if (e && find(e)) names[e] = nameOf(e); }); });
    // T85 (rule 94): who in these findings carries a flag, for the page's flag filter. A flag changes no check; it only filters.
    var carried = Flags.namesByPerson(), personFlags = {};
    out.forEach(function (f) { [f.person, f.other].concat(f.persons || []).forEach(function (e) { if (e && carried[e]) personFlags[e] = carried[e]; }); });
    return { findings: out, flags: flags, names: names, marks: Audit.marks(out), personFlags: personFlags, flagList: Flags.list() };
  },

  // T61: the finding a batch fix stands on, found again on the server (the page's list is never trusted),
  // with what this technician may do about it.
  batchTarget_: function (tech, findingId) {
    var f = Audit.list('').findings.filter(function (x) { return x.id === String(findingId || '') && x.check === 'batchSchool'; })[0];
    if (!f) throw Debug.userError('That batch finding is gone: the Audit list has changed. Reload it.');
    var fix = f.fixes[0], b = fix.batch;
    return { finding: f, from: b.from, to: b.to, serials: fix.serials, count: b.count, allowed: Admin.mayMove(tech, b.from, b.to) };
  },

  // The preview a technician reads before the batch Fix: every device as Change, No change or Problem.
  previewBatch: function (tech, findingId) {
    var t = Audit.batchTarget_(tech, findingId);
    var p = Bulk.preview('school', t.to, t.serials.join('\n'));
    p.from = t.from; p.to = t.to; p.count = t.count; p.allowed = t.allowed;
    p.text = t.finding.text;
    if (!t.allowed) p.why = 'Your account may not move devices between schools. An admin can tick "Move between schools" or "Anywhere in the district" for you on Management → Technicians.';
    return p;
  },

  // One transaction with one Undo, the copies of the master record before and after (Bulk.run, rule 48).
  runBatch: function (tech, findingId, opts) {
    var t = Audit.batchTarget_(tech, findingId);
    if (!t.allowed) throw Debug.userError('Your account may not move devices between schools. An admin can change that on Management → Technicians.');
    return Bulk.run(tech, 'school', t.to, t.serials.join('\n'), { batch: true });
  },

  // T72 (rule 65): one finding for each school and numbered role that has a number range: the numbers in it that no
  // device holds. Pure: the record's devices in (the schools come from Schools.list()), { id, school, role, text } out.
  MISSING_SHOWN: 60,
  missingNumberFindings: function (devices) {
    var out = [];
    Schools.list().forEach(function (sc) {
      Core.NUMBER_RANGE_ROLES.forEach(function (role) {
        var range = sc.ranges && sc.ranges[role];
        if (!range) return;
        var gone = Plan.missingNumbers(role, sc.code, devices, range);
        if (!gone.length) return;
        var shown = gone.slice(0, Audit.MISSING_SHOWN).join(', ') + (gone.length > Audit.MISSING_SHOWN ? ' and ' + (gone.length - Audit.MISSING_SHOWN) + ' more' : '');
        out.push({ id: 'missingNumbers:' + sc.code + ':' + role.replace(/ /g, '-'), school: sc.code, role: role, numbers: gone,
          text: 'Missing numbers: ' + shown + '. ' + sc.code + ' ' + role + 's run ' + Plan.rangeText(role, range) + ', and no device holds ' + (gone.length === 1 ? 'that number' : 'these numbers') + '.' });
      });
    });
    return out;
  },

  // T64: the lists for a whole school or model draw no device chips (hundreds of devices, one cause); the checks whose
  // chip shows the OU row, and the ones whose chip shows where Meraki last saw the device.
  NO_CHIPS: { annotate: true, aue: true, noAue: true, batchSchool: true, unnumbered: true, missingNumbers: true, calendarSkipped: true, roomOffList: true },
  CHIP_OU: { ou: true, school: true, missing: true, dontFit: true, otherSchool: true, unclearSchool: true, deprovisioned: true },
  CHIP_NET: { offnet: true, macUnknown: true, netUnseen: true, lostOnline: true, disabledOnline: true },

  // Checks that are one list for a whole school or model, not a problem with each device in it:
  // a mark on every row would bury the rows that really have something wrong.
  NO_ROW_MARK: { annotate: true, aue: true, noAue: true, roomOffList: true },

  // Which findings mark which device row on Search. Pure: findings in, { serial: [finding id, ...] } out.
  // A finding belongs to every device it names (devices), or to its own serial. One per check per
  // device, worst level first, then in the order the findings came. Hidden findings (for good, for
  // 30 days, or for a person) mark nothing; checks turned off never made a finding, so they mark nothing.
  marks: function (findings) {
    var rank = { fix: 0, check: 1, info: 2 }, by = {}, seen = {};
    (findings || []).forEach(function (f) {
      if (f.hidden || Audit.NO_ROW_MARK[f.check]) return;
      (f.devices && f.devices.length ? f.devices : f.serial ? [f.serial] : []).forEach(function (s) {
        if (seen[s + ' ' + f.check]) return;
        seen[s + ' ' + f.check] = true;
        (by[s] = by[s] || []).push(f);
      });
    });
    var out = {};
    Object.keys(by).forEach(function (s) {
      out[s] = by[s].map(function (f, i) { return { f: f, i: i }; })
        .sort(function (a, b) { return (rank[a.f.level] - rank[b.f.level]) || (a.i - b.i); })
        .map(function (x) { return x.f.id; });
    });
    return out;
  },

  // Who signed in last on each device's recent active days, counted (T64, also what apparent uses): per
  // device, the last 10 recorded active days in the past 3 weeks, technicians left out.
  // Pure: usage rows ({ serial, date, user }) in, { serial: { total, by: { email: days } } } out.
  /**
   * @param {{serial: string, date: string, user: string}[]} usage
   * @param {string} today ISO date
   * @param {Object<string, *>} techs technicians by email
   * @return {Object<string, {total: number, by: Object<string, number>}>}
   */
  useCounts: function (usage, today, techs) {
    var since = new Date(Date.parse(today) - 21 * 86400000).toISOString().slice(0, 10);
    var by = {}, out = {};
    usage.forEach(function (u) { if (u.date >= since && !techs[u.user]) (by[u.serial] = by[u.serial] || []).push(u); });
    Object.keys(by).forEach(function (serial) {
      var rows = by[serial].sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 10);
      var count = {};
      rows.forEach(function (u) { count[u.user] = (count[u.user] || 0) + 1; });
      out[serial] = { total: rows.length, by: count };
    });
    return out;
  },

  // Apparent user per device: the person signed in last on at least n of its
  // last 10 recorded active days in the past 3 weeks, and on most of them
  // (60%). Technicians never count.
  apparent: function (usage, today, n, techs) {
    var counts = Audit.useCounts(usage, today, techs), out = {};
    Object.keys(counts).forEach(function (serial) {
      var c = counts[serial];
      var top = Object.keys(c.by).sort(function (a, b) { return c.by[b] - c.by[a]; })[0];
      if (c.by[top] >= n && c.by[top] / c.total >= 0.6) out[serial] = { user: top, days: c.by[top], of: c.total };
    });
    return out;
  },

  // Assigned devices whose apparent user is someone else's student: pairs
  // (each uses the other's device) are swaps; anything else, a triangle or
  // longer ring included, is one wrong-device finding per person (T09).
  swaps: function (devices, usage, today, on, byEmail, techs) {
    if (!on.swap && !on.wrong) return [];
    var n = Math.min((on.swap || on.wrong).n, (on.wrong || on.swap).n);
    var app = Audit.apparent(usage, today, n, techs);
    var mine = {};
    devices.forEach(function (d) { if (d.role === 'assigned' && d.person) (mine[d.person] = mine[d.person] || []).push(d); });
    var out = [];
    devices.forEach(function (b) {
      var a = app[b.serial];
      if (b.role !== 'assigned' || !a || a.user === b.person || !byEmail[a.user]) return;
      var own = mine[a.user] || [];
      var back = own.filter(function (d) { return app[d.serial] && app[d.serial].user === b.person; })[0];
      if (back && on.swap && own.length === 1 && a.days >= on.swap.n) { out.push({ pair: true, device: back, uses: b }); return; }
      if (!on.wrong || a.days < on.wrong.n) return;
      var cycle = 1, at = b, next = null, ring = [b];
      while (cycle < 8) {
        var user = app[at.serial] && app[at.serial].user;
        next = user && (mine[user] || [])[0];
        if (!next || next.serial === b.serial) break;
        at = next; cycle++; ring.push(next);
      }
      var closed = !!(next && next.serial === b.serial);
      // A triangle: three people, one own device each, each used on enough days.
      var tri = closed && cycle === 3 && on.swap && ring.every(function (d) {
        var u = app[d.serial];
        return u && u.days >= Math.max(on.swap.n, on.wrong.n) && (mine[u.user] || []).length === 1;
      });
      out.push({ pair: false, email: a.user, uses: b, own: own, days: a.days, of: a.of, cycle: closed ? cycle : 0,
        ring: tri ? ring.map(function (d) { return { device: d, user: app[d.serial].user }; }) : null });
    });
    return out;
  },

  // Whom a GAdmin annotated user names: an email in it, or else an exact full
  // name (the Feb 2026 "First Last (grade)" form). A technician's or the
  // enrolling admin's email counts as unset (T08).
  namedUser: function (text, peopleRows, techs, index) {
    text = String(text || '').trim();
    if (!text) return '';
    index = index || Audit.peopleIndex(peopleRows);
    var m = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/.exec(text);
    if (m) {
      var email = m[0].toLowerCase();
      if (techs[email]) return '';
      return index.emails[email] ? email : '';
    }
    var name = text.replace(/\s*\(.*$/, '').trim().toLowerCase();
    var hit = index.names[name];
    return hit && hit.n === 1 ? hit.email : '';
  },

  // The user list indexed for namedUser, built once for a loop over many devices: which emails exist, and for each full
  // name ("first last", lower case) how many people carry it and the first one's email.
  peopleIndex: function (peopleRows) {
    var emails = Object.create(null), names = Object.create(null);
    peopleRows.forEach(function (p) {
      emails[p.email] = true;
      var k = (p.firstName + ' ' + p.lastName).trim().toLowerCase();
      var h = names[k] || (names[k] = { n: 0, email: p.email });
      h.n++;
    });
    return { emails: emails, names: names };
  },


  // The one-list findings (one list of devices or numbers for a school or model): a hide of one covers the items it saw (D14).
  LIST_CHECKS: { annotate: true, aue: true, noAue: true, unnumbered: true, missingNumbers: true, roomOffList: true },

  /** @param {string} findingId @return {string} the items (space separated) a hide of this one-list finding covers now, or '' for any other finding */
  hiddenList_: function (findingId) {
    if (!Audit.LIST_CHECKS[String(findingId).split(':')[0]]) return '';
    var f = Audit.list('').findings.filter(function (x) { return x.id === findingId; })[0];
    return f ? (f.devices || f.numbers || []).join(' ').slice(0, 40000) : '';
  },

  /** @param {string} findingId @return {{serial: (string|undefined), person: (string|undefined)}} the device or person a finding id names, for the Log row (rule 15) */
  logSubject_: function (findingId) {
    var key = String(findingId).split(':')[1] || '', first = key.split('+')[0];
    if (Audit.isPersonKey_(key.toLowerCase())) return { person: key.toLowerCase() };
    return /^[A-Z0-9-]{4,30}$/.test(first) ? { serial: first } : {};
  },

  hide: function (tech, findingId, note, days) {
    days = Math.max(0, Math.min(365, Math.floor(Number(days) || 0)));
    var until = days ? addDays_(today_(), days) : '';
    findingId = String(findingId || '').slice(0, 100);
    if (!/^[a-zA-Z]+:/.test(findingId)) throw Debug.userError('That is not a finding.');
    var reason = String(note || '').slice(0, 300);
    var list = Audit.hiddenList_(findingId);
    Store.withLock(function () {
      var tx = Store.tx(tech.email, 'Hide finding');
      // A one-list finding hidden again (it came back with new items) replaces the old hide.
      if (list) Store.read('Audit_Hidden').filter(function (h) { return h.findingId === findingId; }).forEach(function (h) { tx.del('Audit_Hidden', h._row); });
      tx.append('Audit_Hidden', { findingId: findingId, tech: tech.email, when: tx.when, note: reason, until: until, list: list });
      tx.log(Object.assign({ system: 'Setting', field: 'hidden finding', old: '', 'new': findingId + (until ? ' until ' + until : '') + (reason ? ': ' + reason : '') }, Audit.logSubject_(findingId)));
      Store.commit(tx);
    });
    return { ok: true };
  },

  // T58 (rule 44), the second scope: hide one check on one device, for any person. Stored in
  // Audit_Hidden as "device:<check>:<SERIAL>". Any technician; the reason is optional.
  hideForDevice: function (tech, check, serial, note, days) {
    check = String(check || '');
    serial = Actions.serial(serial);
    var c = Audit.CHECKS.filter(function (x) { return x.id === check; })[0];
    if (!c) throw Debug.userError('That is not an Audit check.');
    if (!/^[A-Z0-9-]{4,30}$/.test(serial)) throw Debug.userError('That finding is not about one device.');
    days = Math.max(0, Math.min(365, Math.floor(Number(days) || 0)));
    var until = days ? addDays_(today_(), days) : '';
    var id = 'device:' + check + ':' + serial;
    // The rows are read inside the lock: an expired exception is deleted by its row number (review H2).
    Store.withLock(function () {
      var old = Audit.hiddenRows_(id); // an expired exception is replaced, not a reason to refuse (T68)
      if (old.active) return;
      var tx = Store.tx(tech.email, 'Hide for a device');
      old.expired.forEach(function (h) { tx.del('Audit_Hidden', h._row); });
      tx.append('Audit_Hidden', { findingId: id, tech: tech.email, when: tx.when, note: String(note || '').slice(0, 300), until: until });
      tx.log({ serial: serial, system: 'Setting', field: 'hidden for a device', old: '', 'new': c.label + (until ? ' until ' + until : '') + (note ? ': ' + String(note).slice(0, 300) : '') });
      Store.commit(tx);
    });
    return { ok: true };
  },

  /** @param {string} key a person in a finding @return {boolean} an email, or a manual user's key (T85, rule 96) */
  isPersonKey_: function (key) { return /^[^@\s:]+@[^@\s:]+$/.test(key) || Core.isManualKey(key); },

  // T13, per-person exceptions: hide one check for one person on every device,
  // now and later (an IEP student allowed a Windows laptop, a teacher who works
  // on two Chromebooks). Stored in Audit_Hidden as "person:<check>:<email>";
  // Unhide on any of its findings removes it.
  hideForPerson: function (tech, check, person, note, days, also) {
    check = String(check || '');
    person = String(person || '').trim().toLowerCase();
    var c = Audit.CHECKS.filter(function (x) { return x.id === check; })[0];
    if (!c) throw Debug.userError('That is not an Audit check.');
    if (!Audit.isPersonKey_(person)) throw Debug.userError('That finding is not about one person.');
    days = Math.max(0, Math.min(365, Math.floor(Number(days) || 0)));
    var until = days ? addDays_(today_(), days) : '';
    // T68: a finding about several people (a swap) is hidden for all of them: `also` names the others. One transaction.
    var people = [person];
    (Array.isArray(also) ? also : []).slice(0, 5).forEach(function (e) {
      e = String(e || '').trim().toLowerCase();
      if (Audit.isPersonKey_(e) && people.indexOf(e) < 0) people.push(e);
    });
    Store.withLock(function () { // read inside the lock: an expired exception is deleted by its row number (review H2)
      var tx = Store.tx(tech.email, 'Hide for a person');
      var added = 0;
      people.forEach(function (p) {
        var id = 'person:' + check + ':' + p;
        var old = Audit.hiddenRows_(id); // an expired exception is replaced, not a reason to refuse
        if (old.active) return;
        old.expired.forEach(function (h) { tx.del('Audit_Hidden', h._row); });
        tx.append('Audit_Hidden', { findingId: id, tech: tech.email, when: tx.when, note: String(note || '').slice(0, 300), until: until });
        tx.log({ person: p, system: 'Setting', field: 'hidden for a person', old: '', 'new': c.label + (until ? ' until ' + until : '') + (note ? ': ' + String(note).slice(0, 300) : '') });
        added++;
      });
      if (added) Store.commit(tx);
    });
    return { ok: true };
  },

  // T68 (rule 44): the Audit_Hidden rows of one exception, as the one still in force (active) and the ones whose
  // "until" date has passed (expired). Only a row in force blocks adding the exception again.
  hiddenRows_: function (findingId) {
    var today = today_();
    var rows = Store.read('Audit_Hidden').filter(function (h) { return h.findingId === findingId; });
    var live = rows.filter(function (h) { return !h.until || h.until >= today; });
    return { active: live.length > 0, expired: rows.filter(function (h) { return live.indexOf(h) < 0; }) };
  },

  // T68: `persons` are the other people the finding is about; an exception added for a swap sits on each of them
  // (hideForPerson), so Unhide takes it off each, or the finding would stay hidden by the second person's row.
  unhide: function (tech, findingId, persons) {
    var p = /^person:([^:]+):(.+)$/.exec(findingId);
    var ids = [findingId];
    if (p && Array.isArray(persons)) persons.slice(0, 5).forEach(function (e) {
      var id = 'person:' + p[1] + ':' + String(e || '').trim().toLowerCase();
      if (ids.indexOf(id) < 0) ids.push(id);
    });
    Store.withLock(function () { // read inside the lock: the rows are deleted by row number (review H2)
      var rows = Store.read('Audit_Hidden').filter(function (h) { return ids.indexOf(h.findingId) >= 0; });
      if (!rows.length) return;
      var tx = Store.tx(tech.email, 'Unhide finding');
      rows.forEach(function (h) { tx.del('Audit_Hidden', h._row); });
      if (p) rows.forEach(function (h) {
        var pm = /^person:([^:]+):(.+)$/.exec(h.findingId);
        tx.log({ person: pm[2], system: 'Setting', field: 'hidden for a person', old: ((Audit.CHECKS.filter(function (x) { return x.id === pm[1]; })[0] || {}).label || pm[1]), 'new': '' });
      });
      else if (/^device:([^:]+):(.+)$/.test(findingId)) {
        var dv = /^device:([^:]+):(.+)$/.exec(findingId);
        tx.log({ serial: dv[2], system: 'Setting', field: 'hidden for a device', old: ((Audit.CHECKS.filter(function (x) { return x.id === dv[1]; })[0] || {}).label || dv[1]), 'new': '' });
      } else tx.log(Object.assign({ system: 'Setting', field: 'hidden finding', old: findingId, 'new': '' }, Audit.logSubject_(findingId)));
      Store.commit(tx);
    });
    return { ok: true };
  },

  // Rule 59: a leaver's, or a missing account's, device is either collected (unassign: it becomes a spare) or was not
  // returned (delete it as lost). The reason names nobody.
  // @param {string} serial the device
  // @param {string} why what the finding saw, in the delete reason: "account suspended" or "no Google account"
  // @return {Array} the two fixes
  returnFixes: function (serial, why) {
    return [{ label: 'Collected: unassign', past: 'Unassigned', fn: 'unassignDevice', args: [serial] },
      { label: 'Not returned: delete as lost', past: 'Deleted as lost', fn: 'deleteDevice', args: [serial, 'lost: not returned (' + why + ')'] }];
  },

  ordinal: function (grade) {
    var g = String(grade);
    if (g === 'K' || g === '0') return 'K';
    var n = Number(g);
    if (!n) return g;
    var s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
    return n + s;
  },
  ou: function (path) { return String(path || '').replace(/^\//, '') || '(no OU)'; },
  roleText: function (d) { return d.role + (d.number ? ' ' + d.number : ''); },

  // Loaners that should not go home (T13 answer 5: repair loaners and every
  // high school loaner do).
  letters: function (s) { return String(s || '').toUpperCase().replace(/[^A-Z]/g, ''); },
  // The surname part of a Windows name: after the school-and-model part, digits
  // dropped (NPS14-ADAMI, NHS7440-GLAMBIA, CO-COLLINS3440 -> ADAMI, GLAMBIA, COLLINS).
  hostSurname: function (host) { return Audit.letters(String(host || '').split('-').slice(1).join('')); },

  // Rule 75: a custom laptop name that carries a role and a number, not a surname: NPS7420-SubLnr3 is school, model, "sub loaner" and 3.
  // The words a technician uses for each role, lower case, with the separators dropped.
  ROLE_NAME_WORDS: {
    'sub loaner': ['sublnr', 'subloaner', 'subloan', 'subln', 'sub', 'substitute', 'substitutelnr', 'substituteloaner'],
    'library loaner': ['liblnr', 'libloaner', 'libloan', 'libln', 'lib', 'library', 'librarylnr', 'libraryloaner'],
    'repair loaner': ['replnr', 'repairlnr', 'repairloaner', 'repairloan', 'repln', 'repair'],
    'staff loaner': ['stflnr', 'stafflnr', 'staffloaner', 'stfloaner', 'stfln'],
    'lab station': ['lab', 'labstn', 'labstation', 'station', 'stn'],
    'spare': ['spare'],
    'kiosk': ['kiosk']
  },

  /**
   * The role and number a hostname's custom part names, or null when it is a surname (or nothing): the part after the first dash is a role
   * word and then digits, the digits optional (NPS7420-SubLnr3, NPS7440-SPARE1, NHS7420-Lab-12). The surname check does not read such a
   * name (nameMatches answers null), and Add offers the role and the number.
   * @param {string} host @return {?{role: string, number: string}}
   */
  roleName: function (host) {
    var rest = String(host || '').split('-').slice(1).join('').replace(/[\s_]/g, '').toLowerCase();
    var m = /^([a-z]+)(\d{0,3})$/.exec(rest);
    if (!m) return null;
    var role = Object.keys(Audit.ROLE_NAME_WORDS).filter(function (r) { return Audit.ROLE_NAME_WORDS[r].indexOf(m[1]) >= 0; })[0];
    return role ? { role: role, number: m[2] ? String(Number(m[2])) : '' } : null;
  },
  // true / false, or null when there is nothing to compare. Windows cuts names
  // to 15 characters and NES to 7 letters, and NHS puts the first initial in
  // front, so either one being the start of the other counts as a match.
  nameMatches: function (host, lastName) {
    var tok = Audit.hostSurname(host), last = Audit.letters(lastName);
    if (tok.length < 3 || !last || Audit.roleName(host)) return null; // a role name (rule 75) is nobody's surname
    // Hyphenated or two-word surnames: the whole, or any part of 3+ letters.
    var lasts = [last].concat(String(lastName || '').split(/[\s-]+/).map(Audit.letters).filter(function (x) { return x.length >= 3 && x !== last; }));
    function m(t) { return t.length >= 3 && lasts.some(function (l) { return l.indexOf(t) === 0 || t.indexOf(l) === 0; }); }
    return m(tok) || m(tok.slice(1));
  },

  /**
   * Whether an OU holds staff devices (the person-and-device check, T70): it is, or is under, a school's own staff OU, or
   * a level of its path starts with one of the District's "staff OU names" (Faculty, Staff, Admin at first).
   * @param {string} path a GAdmin OU path @return {boolean}
   */
  staffOu: function (path) {
    return Core.staffOuPath(path, District.get().values.staffOuWords, Core.getSchools());
  },

  // Rule 74: whether a student's grade has its own device. Each school has a setting, "lowest grade with its own device"
  // (Management → Schools; NES: 3), blank for every grade; a lower grade shares, so "Student has no assigned device" stays quiet for
  // it. A student whose grade is not recorded is treated as having one: the usage evidence alone decides.
  getsDevice: function (p) {
    var s = Core.schoolOf(Core.getSchools(), Core.studentPlace(Actions.person(p)).school || p.school); // the school their OU names (rule 63), IIQ's only as the hint
    var lowest = s && s.lowestDeviceGrade ? Number(s.lowestDeviceGrade) : 0;
    if (!lowest) return true;
    var raw = String(p.grade == null ? '' : p.grade).trim().toUpperCase();
    var g = raw === 'K' ? 0 : /^\d+$/.test(raw) ? Number(raw) : null;
    return g === null || g >= lowest;
  },

  // How far back Google Admin's active days reach (the activeTimeRanges the nightly copy counts).
  GADMIN_WINDOW_DAYS: 30,

  FIELD_NAMES: { annotatedUser: 'annotated user', annotatedLocation: 'location', annotatedAssetId: 'Asset ID', notes: 'notes', orgUnitPath: 'OU', deprovision: 'deprovision' },

  // "Weekdays" after `from` up to and including `to` (ISO dates): the school days of `school` where a loaded school calendar covers
  // the dates, plain weekdays where it does not (T76, rule 92). Calendar.schoolDays is the one place that counts them.
  weekdays: function (from, to, school) { return Calendar.schoolDays(from, to, school); },
  // Why a count starts where it does (m1): 'school started on 2027-08-31' when the quiet window ended that day, else 'it was added on ...'.
  sinceWhy_: function (from, quietEnd) { return from === quietEnd ? 'school started on ' + from : 'it was added on ' + from; },
  // The word for what weekdays counted: 'school days' when the calendar covered all of it, else 'weekdays'.
  dayWord: function (from, to, school) { return Calendar.span(from, to, school).word; },

  // Devices that neither Google Admin nor PDQ is expected to know: equipment,
  // and panels, displays and printers by their model (register: by asset type).
  untracked: function (d) {
    return d.role === 'equipment' || /panel|display|projector|printer|promethean|smart ?board|\btv\b/i.test(d.model || '');
  },

  // Why a PDQ serial cannot be a real one, or '' (register: 3 of 299 real devices).
  oddSerial: function (serial, model) {
    var s = String(serial).replace(/^FX/, ''); // F1 fixture serials carry an FX prefix
    if (/to be filled|default string|system serial|o\.e\.m|^none$|^0+$|123456789/i.test(s)) return 'placeholder text from the maker';
    if (/vmware|virtual|parallels|^vbox/i.test(s)) return 'a virtual machine\'s ID';
    if (/\s/.test(s)) return 'it has spaces in it';
    if (/^(dell|latitude|optiplex|precision|vostro|xps)/i.test(model || '') && !/^[A-Z0-9]{5,7}$/i.test(s)) return 'not a Dell service tag';
    return '';
  },

  // Any loaner can go home (rule 43): every loaner role at every school; Management's per-school switch decides which are watched.
  stayLoaner: function (d) { return /loaner$/.test(d.role); },

  // T58, rules 41 and 42. The usage-based checks stay silent from the quiet window's start up to its end.
  USAGE_CHECKS: { idle: true, unused: true, offnet: true, macUnknown: true, spare: true, nodevice: true, lastLogin: true, netUnseen: true },
  quiet: function (today, values) {
    // A loaded school calendar decides: from the day after the last day to the day before the next first day (T76, rule 92).
    if (Calendar.current()) { var s = Rollover.summerOf(today, values); return today >= s.from && today < s.to; }
    var md = String(today).slice(5, 10), a = String((values && values.quietFrom) || '06-20'), b = String((values && values.quietTo) || '09-01');
    return a <= b ? md >= a && md < b : md >= a || md < b;
  },

  // Which roles each usage check can look at, and which start on (rule 42, 43). A school's own switches
  // (its row of the Schools tab, T59: { 'check:role': true|false }, only what differs) override these.
  USAGE_ROLES: {
    unused: ['windows laptop', 'windows desktop', 'lab station', 'kiosk', 'equipment', 'library loaner', 'repair loaner', 'sub loaner', 'staff loaner'],
    spare: ['spare'],
    offnet: ['library loaner', 'sub loaner', 'staff loaner', 'repair loaner']
  },
  USAGE_START_ON: { unused: ['windows laptop', 'lab station'], spare: ['spare'], offnet: ['library loaner', 'sub loaner', 'staff loaner'] },
  USAGE_WORDS: { unused: 'Unused', spare: 'In use (spares)', offnet: 'Off the network' },
  /** @return {Object<string, Object<string, boolean>>} each school's stored switches, by school code (from the Schools data) */
  usageSetting: function () {
    var out = {};
    Schools.list().forEach(function (s) { out[s.code] = s.usage || {}; });
    return out;
  },
  usageOn: function (map, check, school, role) {
    var roles = Audit.USAGE_ROLES[check];
    if (!roles || roles.indexOf(role) < 0) return false;
    var own = map && map[school] && map[school][check + ':' + role];
    return own === undefined ? Audit.USAGE_START_ON[check].indexOf(role) >= 0 : own === true;
  },

  /** The usage checks, for Management → Schools: each with its roles and the roles that start on. */
  usageChecks: function () {
    return Object.keys(Audit.USAGE_ROLES).map(function (c) {
      return { id: c, label: Audit.USAGE_WORDS[c], roles: Audit.USAGE_ROLES[c], start: Audit.USAGE_START_ON[c] };
    });
  },

  /** One school's switches as a grid: every 'check:role' on or off, given the differences it stores. @return {Object<string, boolean>} */
  usageGrid: function (code, stored) {
    var map = {}, out = {};
    map[code] = stored || {};
    Object.keys(Audit.USAGE_ROLES).forEach(function (c) { Audit.USAGE_ROLES[c].forEach(function (r) { out[c + ':' + r] = Audit.usageOn(map, c, code, r); }); });
    return out;
  },

  /**
   * The differences from the start values that a grid ({ 'check:role': bool }) stands for, given a school's stored
   * ones: switches the grid leaves out keep their stored value. Throws for a key that is not a usage check.
   * @return {Object<string, boolean>}
   */
  usageStored: function (stored, grid) {
    var out = Object.assign({}, stored || {});
    Object.keys(grid || {}).forEach(function (key) {
      var m = /^([a-z]+):(.+)$/.exec(key);
      if (!m || !Audit.USAGE_ROLES[m[1]] || Audit.USAGE_ROLES[m[1]].indexOf(m[2]) < 0) throw Debug.userError('That is not a usage check.');
      var want = grid[key] === true;
      if (want === (Audit.USAGE_START_ON[m[1]].indexOf(m[2]) >= 0)) delete out[key]; else out[key] = want;
    });
    return out;
  },

  // One device as a chip on a finding (T64): model, serial, who it is assigned to, who actually uses it (the
  // apparent user; a loaner's or an unrecorded device's latest user; a Windows device's PDQ last user), and when it
  // was last active, plus the rows this finding needs (status, account, OU, PDQ name, network).
  // Pure: the record, the copies and the usage counts in, one plain object out.
  /**
   * @param {string} serial
   * @param {{check: string, serial: string}} f the finding the chip sits on
   * @param {{rec: ?Object, g: ?Object, w: ?Object, mk: ?Object, deleted: ?Object, byEmail: Object, today: string, idleN: number,
   *   apparent: ?{user: string}, staffByUser: Object<string, string>, emailOfId: Object<string, string>, who: function(string): string}} x
   * @return {{serial: string, model: string, assigned: string, usedBy: string, differs: boolean, lastActive: string, idle: string, dead: boolean, rows: Array<string[]>}}
   *   lastActive is an ISO date, or a timestamp when the device synced on its last active day, or ''.
   */
  chip: function (serial, f, x) {
    var d = x.rec, c = x.g, w = x.w, mk = x.mk;
    var chip = { serial: serial, model: (c && c.model) || (w && w.model) || (d && d.model) || (x.deleted && Views.deletedModel(x.deleted)) || '',
      assigned: '', usedBy: '', differs: false, lastActive: '', idle: '', dead: false, rows: [] };
    chip.assigned = d ? (d.role === 'assigned' ? (d.person ? x.who(d.person) : 'Nobody') : Audit.roleText(d).charAt(0).toUpperCase() + Audit.roleText(d).slice(1))
      : x.deleted ? 'Deleted device' : 'Not in the record';
    // Who uses it. Assigned devices go by the apparent user only (one sign-in is not use); a loaner, a spare and a
    // device not in the record by the latest user; lab stations and kiosks have nobody.
    var user = '';
    if (c) {
      if (!d || /loaner$/.test(d.role)) user = c.latestUser || '';
      else if (d.role === 'spare') user = (x.apparent && x.apparent.user) || c.latestUser || '';
      else if (d.role === 'assigned') user = (x.apparent && x.apparent.user) || '';
    } else if (w && w.lastUser) {
      var last = String(w.lastUser).split(',')[0].trim();
      user = x.staffByUser[last] || x.emailOfId[last] || '';
      if (!user) chip.usedBy = last; // a local account, or a name the tool cannot place: as PDQ says it
    }
    if (user) {
      chip.usedBy = x.who(user);
      chip.differs = !!(d && d.role === 'assigned' && d.person && user !== d.person);
    }
    if (c && c.lastActive) chip.lastActive = c.lastSync && String(c.lastSync).slice(0, 10) === c.lastActive ? c.lastSync : c.lastActive;
    else if (w && w.lastSeen) chip.lastActive = String(w.lastSeen);
    if (d && d.role === 'assigned' && c && c.lastActive) {
      var idle = Audit.weekdays(c.lastActive, x.today, d.school);
      if (idle >= x.idleN) chip.idle = idle + ' ' + Audit.dayWord(c.lastActive, x.today, d.school) + ' idle';
    }
    if (c && c.status && c.status !== 'ACTIVE') {
      var st = String(c.status).toLowerCase().replace(/_/g, ' ');
      chip.rows.push(['Status', st.charAt(0).toUpperCase() + st.slice(1) + (f.check === 'lost' && f.serial === serial ? ' (lost)' : ''), 'bad']);
      chip.dead = true;
    }
    var owner = d && d.person && x.byEmail[d.person];
    if (owner && owner.suspended === 'yes') { chip.rows.push(['Account', 'Suspended', 'bad']); chip.dead = true; }
    if (x.deleted) chip.dead = true;
    if (Audit.CHIP_OU[f.check] && c) chip.rows.push(['OU', Audit.ou(c.orgUnit)]);
    if (w && w.hostname) chip.rows.push(['PDQ name', w.hostname]);
    if (Audit.CHIP_NET[f.check] && mk && mk.lastSeen) chip.rows.push(['Network', (mk.network || '') + (mk.ap ? ', ' + mk.ap : ''), '', String(mk.lastSeen)]);
    return chip;
  },

  // A finding's expanded view (T30): every fact the copies hold on its devices.
  evidence: function (serials) {
    serials = (serials || []).slice(0, 6).map(Actions.serial);
    var rec = Views.byKey(Store.read('Devices'), 'serial'), g = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    var w = Views.byKey(Store.read('PDQ_Copy'), 'serial'), m = Views.byKey(Store.read('Meraki_Copy'), 'serial');
    var people = Views.byKey(Store.read('People'), 'email');
    var usage = Store.read('Usage');
    var nameFor = Views.namer(people);
    function name(e) { return nameFor(e) || e; }
    return serials.map(function (s) {
      var d = rec[s], c = g[s], p = w[s], k = m[s];
      return {
        serial: s,
        record: d ? Audit.roleText(d) + ' at ' + d.school + (d.person ? ', ' + name(d.person) : '') : 'not in the record',
        gadmin: c ? c.model + '; OU ' + Audit.ou(c.orgUnit) + '; ' + String(c.status).toLowerCase() + '; last sync ' + String(c.lastSync).slice(0, 10) + '; ' + (c.activeDays || 0) + ' active days' +
          (c.lastActive ? ', last ' + c.lastActive : '') + (c.autoUpdate ? '; auto update until ' + c.autoUpdate : '') + (c.lastIp ? '; IP ' + c.lastIp : '') : '',
        pdq: p ? p.hostname + '; ' + p.model + '; last seen ' + String(p.lastSeen).slice(0, 10) + (p.lastUser ? '; last user ' + p.lastUser : '') : '',
        meraki: k ? (k.lastSeen ? 'last seen ' + k.lastSeen.slice(0, 16).replace('T', ' ') + ' UTC on ' + k.network + (k.ap ? ', ' + k.ap : '') + (k.ssid ? ', ' + k.ssid : '') : 'never seen') : '',
        usage: usage.filter(function (u) { return u.serial === s; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 10)
          .map(function (u) { return { date: u.date, who: name(u.user), minutes: Number(u.minutes) || 0 }; })
      };
    });
  }
};
