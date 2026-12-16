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
    { id: 'leaver', icon: '@', label: 'Assigned to a deactivated account', level: 'fix' },
    { id: 'ou', icon: 'OU', label: 'Wrong class-year OU', level: 'fix' },
    { id: 'annotated', icon: '≠', label: 'GAdmin names a different user', level: 'check' },
    { id: 'annotate', icon: 'W', label: 'Annotated fields never written by the tool (one list per school)', level: 'fix' },
    { id: 'behind', icon: '↻', label: 'Google Admin is behind the record or the person', level: 'fix' },
    { id: 'outside', icon: '✎', label: 'Changed by hand in Google Admin (location, Asset ID, notes)', level: 'check' },
    { id: 'lost', icon: '⊘→', label: 'Disabled (lost) device; its owner uses a spare', level: 'fix' },
    { id: 'dontFit', icon: '≠', label: 'Person and device don’t fit (student with a staff or Windows device, or the reverse)', level: 'check' },
    { id: 'outgrown', icon: '↑', label: 'Student has outgrown the device’s school', level: 'check' },
    { id: 'otherSchool', icon: 'S→', label: 'Student is at another school than the device', level: 'check' },
    { id: 'spare', icon: 'SP', label: 'Spare in use', level: 'fix', n: 5, nLabel: 'active days' },
    { id: 'idle', icon: '30', label: 'Assigned device idle', level: 'info', n: 30, nLabel: 'days' },
    { id: 'nodevice', icon: '0', label: 'Student has no assigned device', level: 'fix', n: 5, nLabel: 'days signed in' },
    { id: 'several', icon: '2+', label: 'Student has more than one device', level: 'check' },
    { id: 'number', icon: '#', label: 'Number used twice', level: 'fix' },
    { id: 'missing', icon: '+', label: 'In GAdmin, not in the record', level: 'fix' },
    { id: 'deprovisioned', icon: '✕', label: 'Deprovisioned in GAdmin, still in inventory', level: 'fix' },
    { id: 'disabled', icon: '⊘', label: 'Disabled or in an unusual Google Admin status, and nothing replaces it', level: 'check' },
    { id: 'school', icon: 'S', label: 'GAdmin OU is at another school', level: 'check' },
    { id: 'aue', icon: '!', label: 'Past auto update (one list)', level: 'info' },
    { id: 'noAue', icon: '?', label: 'ChromeOS model with no auto update date', level: 'check' },
    { id: 'pdqUser', icon: 'PC', label: 'PDQ: laptop last used by another staff member', level: 'check' },
    { id: 'pdqMissing', icon: '+W', label: 'In PDQ, not in the record', level: 'fix' },
    { id: 'spareInPdq', icon: 'SW', label: 'Spare that is not a Chromebook is still in PDQ', level: 'fix' },
    { id: 'incomplete', icon: '∅', label: 'Device missing a school, a role or a required room', level: 'check' },
    { id: 'pdqName', icon: 'Aa', label: 'Laptop name names someone else', level: 'check' },
    { id: 'pdqSchool', icon: 'S', label: 'Laptop name is for another school', level: 'check' },
    { id: 'offnet', icon: '⌂', label: 'School-day loaner used off the district network', level: 'check', n: 3, nLabel: 'days' },
    { id: 'macUnknown', icon: '?', label: 'School-day loaner in use but unknown to Meraki', level: 'info' },
    { id: 'merakiUnclaimed', icon: 'W?', label: 'Meraki sees a device nobody claims', level: 'check' },
    { id: 'netUnseen', icon: 'Wi', label: 'Meraki-only device not seen (idle days)', level: 'info' },
    { id: 'unusedLoaner', icon: 'Zz', label: 'Shelved loaner unused (idle days; off until Jake decides)', level: 'info', off: true },
    { id: 'unused', icon: 'Zz', label: 'Lab station, kiosk or Windows laptop unused (idle days)', level: 'info' },
    { id: 'overdue', icon: 'R', label: 'Repair past its due date', level: 'check' },
    { id: 'copyOld', icon: '⏱', label: 'Nightly copy failed or out of date', level: 'check' },
    { id: 'recordOnly', icon: '−', label: 'In the record, not in Google Admin or PDQ (waits after a device is added or imported)', level: 'check', n: 10, nLabel: 'weekdays to enroll' },
    { id: 'noAccount', icon: '@?', label: 'Assigned to an address with no Google account', level: 'check' },
    { id: 'twoLoaners', icon: 'L2', label: 'Student holds two loaners', level: 'check' },
    { id: 'deletedActive', icon: '↺', label: 'Deleted device still active in Google Admin', level: 'check' },
    { id: 'pdqFactory', icon: 'Aa', label: 'Laptop still has its factory name', level: 'check' },
    { id: 'pdqStudent', icon: 'PC', label: 'Staff laptop last used by a student or a local account', level: 'check' },
    { id: 'pdqSerial', icon: 'SN', label: 'PDQ serial looks wrong', level: 'info' },
    { id: 'earlierChange', icon: '?!', label: 'An earlier change may not have reached Google Admin', level: 'check' },
    { id: 'disabledOnline', icon: '⊘!', label: 'Disabled device is online again', level: 'check' },
    { id: 'lostOnline', icon: 'L!', label: 'Lost (deleted) device is on the network again', level: 'check' },
    { id: 'lastLogin', icon: 'zz', label: 'Has a device but has not signed in to Google', level: 'check', n: 15, nLabel: 'weekdays' },
    { id: 'noIiq', icon: 'IQ', label: 'Student in Google Admin, not in IIQ', level: 'check' },
    { id: 'iiqMissing', icon: 'IQ', label: 'IIQ is missing a grade, school or ID number, or has an ID of the wrong length (one list per school)', level: 'info' },
    { id: 'classOu', icon: 'OU+', label: 'Next year’s class-year OU is missing (June to September)', level: 'check' },
    { id: 'dupSerial', icon: '2=', label: 'Two Google Admin or PDQ records share a serial', level: 'check' },
    { id: 'iiqOnly', icon: 'IQ', label: 'In IIQ with no Google account (one list per school)', level: 'check' },
    { id: 'numberMove', icon: '#→', label: 'Replaced device: move its number to the new one', level: 'fix' },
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
    Settings.set('AUDIT_FLAGS', JSON.stringify(out));
    var tx = Store.tx(tech.email, 'Audit flags');
    changes.forEach(function (c) { tx.log({ system: 'Setting', field: 'audit flag', old: c.label + ': ' + c.old, 'new': c.label + ': ' + c['new'] }); });
    Store.withLock(function () { Store.commit(tx); });
    return Audit.flags();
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
    var find = Views.finder(byEmail); // People, then Former_People (T48): names only; the checks below use byEmail
    var g = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    var deleted = Views.byKey(Store.read('Deleted_Devices'), 'serial');
    var techs = Views.byKey(Store.read('Techs'), 'email');
    var hidden = Views.byKey(Store.read('Audit_Hidden').filter(function (h) { return !h.until || h.until >= now_().toISOString().slice(0, 10); }), 'findingId');
    var pdq = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    var meraki = Views.byKey(Store.read('Meraki_Copy'), 'serial');
    var usage = Store.read('Usage');
    var lastUse = {};
    usage.forEach(function (u) { if (!lastUse[u.user] || u.date > lastUse[u.user].date) lastUse[u.user] = u; });
    var idleN = (flags.filter(function (f) { return f.id === 'idle'; })[0] || {}).n || 30;
    var staffByUser = {};
    peopleRows.forEach(function (p) { if (p.role === 'staff') staffByUser[String(p.email).split('@')[0]] = p.email; });
    var today = now_().toISOString().slice(0, 10);
    var copiesRan = Object.keys(g).length > 0 && Object.keys(pdq).length > 0;
    var inRecord = Views.byKey(devices, 'serial');
    var lastDone = {}, addedOn = {};
    // A scan of the Log reads only the columns it uses, never the whole tab as rows (T45).
    Store.findLogRows(Audit.LOG_COLS, function (r) {
      if (r.system === 'Record' && (r.action === 'Import' || r.action === 'Add device') && (!addedOn[r.serial] || r.when > addedOn[r.serial].when)) addedOn[r.serial] = r;
      if (r.system !== 'GAdmin' || r.result !== 'done' || !Actions.COPY_FIELD[r.field] || r.field === 'deprovision') return false;
      var m = lastDone[r.serial] = lastDone[r.serial] || {};
      if (!m[r.field] || r.when >= m[r.field].when) m[r.field] = r;
      return false;
    });
    var waitingNow = Views.byKey(Store.read('Waiting'), 'serial');
    var neverWritten = {};
    var lostBy = {}, spareFor = {};
    devices.forEach(function (d) {
      var c = g[d.serial];
      if (d.role === 'assigned' && d.person && c && c.status === 'DISABLED') lostBy[d.person] = d;
      if (d.role === 'spare' && c && c.latestUser && Number(c.activeDays) >= 1) spareFor[c.latestUser] = d.serial;
    });
    var out = [];

    function nameOf(email) { return Views.displayName(find(email)) || email; }
    function who(email) {
      var p = find(email);
      if (!p) return email;
      if (p.former) return nameOf(email);
      return nameOf(email) + (p.role === 'staff' ? ' (' + p.school + ' staff)' : p.grade ? ' (' + Audit.ordinal(p.grade) + ')' : '');
    }
    function add(check, d, text, fixes, extra) {
      if (!on[check]) return;
      var f = Object.assign({
        id: check + ':' + (d.serial || d.person), check: check, level: on[check].level, icon: on[check].icon,
        school: d.school || '', serial: d.serial || '', person: d.person || '', text: text, fixes: fixes || []
      }, extra || {});
      if (school && f.school !== school) return;
      // Line 2 (T30): the facts that decide the fix, from the nightly copies.
      if (f.facts === undefined) {
        var c0 = f.serial && g[f.serial], w0 = f.serial && pdq[f.serial];
        f.facts = c0 ? 'Google Admin: ' + (c0.lastActive ? 'last active ' + c0.lastActive : 'no active day') + (c0.latestUser ? ', last user ' + who(c0.latestUser) : '') + ', OU ' + Audit.ou(c0.orgUnit)
          : w0 ? 'PDQ: ' + w0.hostname + ', last seen ' + String(w0.lastSeen).slice(0, 10) + (w0.lastUser ? ', last user ' + w0.lastUser : '') : '';
      }
      // Hidden one finding at a time, or (T13) one check for one person on every device, now and later.
      var rule = hidden[f.id] || (f.person && hidden['person:' + f.check + ':' + f.person]);
      f.hidden = rule ? { by: rule.tech, when: rule.when, until: rule.until || '', rule: rule.findingId, forPerson: rule.findingId !== f.id, note: rule.note || '' } : null;
      out.push(f);
    }
    function days(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }

    var bySchoolNumber = {};
    var assignedTo = {};
    devices.forEach(function (d) {
      var p = byEmail[d.person];
      var person = Actions.person(p);
      var c = g[d.serial];
      if (d.number) (bySchoolNumber[d.school + ' ' + d.number] = bySchoolNumber[d.school + ' ' + d.number] || []).push(d);
      if (d.role === 'assigned' && d.person) (assignedTo[d.person] = assignedTo[d.person] || []).push(d);

      var rep = d.repair && Actions.parseRepair(d.repair);
      if (rep && rep.due < today) {
        add('overdue', d, d.serial + (d.person ? ' (' + who(d.person) + ')' : '') + ' was due back from repair on ' + rep.due + ' (' + days(rep.due, today) + ' days ago)' +
          (rep.ticket ? ', IIQ ticket ' + rep.ticket : '') + (rep.loaner ? '; repair loaner ' + rep.loaner + ' is still out' : '') + '.',
          [{ label: 'Back from repair', past: 'Back', fn: 'backFromRepair', args: [d.serial], serials: rep.loaner ? [d.serial, rep.loaner] : [d.serial] }]);
      }
      if (d.role === 'assigned' && p && p.suspended === 'yes') {
        add('leaver', d, d.serial + ' is assigned to ' + who(d.person) + ', whose Google account is deactivated.',
          [{ label: 'Unassign (it becomes a spare)', past: 'Unassigned', fn: 'unassignDevice', args: [d.serial] }]);
      }
      // A loaner that should stay at school (T13 answer 5): used since the
      // district network last saw it, N days ago or more.
      var w = pdq[d.serial], mk = meraki[d.serial];
      var used = [c && c.lastActive, w && String(w.lastSeen || '').slice(0, 10)].filter(Boolean).sort().pop() || '';
      if (mk && mk.lastSeen && Audit.stayLoaner(d) && on.offnet) {
        var seen = mk.lastSeen.slice(0, 10);
        if (used > seen && days(seen, today) >= on.offnet.n) {
          add('offnet', d, Audit.roleText(d) + ' ' + d.serial + ' was used on ' + used + ', but the district network last saw it on ' + seen +
            ' (' + days(seen, today) + ' days ago' + (mk.ap ? ', ' + mk.ap : '') + '). It may have gone home.', [],
            { facts: 'Meraki: ' + mk.network + (mk.ssid ? ', ' + mk.ssid : '') + (c && c.latestUser ? '; Google Admin last user ' + who(c.latestUser) : '') });
        }
      }
      // T31: a device only Meraki knows (a MAC in the record, no Google Admin or PDQ record).
      if (mk && d.mac && !c && !w && on.netUnseen && (!mk.lastSeen || days(mk.lastSeen.slice(0, 10), today) >= idleN)) {
        add('netUnseen', d, Audit.roleText(d) + ' ' + d.serial + (d.room ? ' (' + d.room + ')' : '') + (mk.lastSeen ? ' was last seen by Meraki on ' + mk.lastSeen.slice(0, 10) + ', ' +
          days(mk.lastSeen.slice(0, 10), today) + ' days ago.' : ': Meraki has never seen its MAC ' + d.mac + '.'), []);
      }
      if (mk && !mk.lastSeen && Audit.stayLoaner(d) && used && days(used, today) <= 3) {
        add('macUnknown', d, Audit.roleText(d) + ' ' + d.serial + ' was used on ' + used + ', but Meraki has never seen its MAC' + (mk.mac ? ' (' + mk.mac + ')' : '') +
          ', so the off-network check cannot watch it. It may be showing Meraki a different MAC (T25).', []);
      }
      // In service but unused (T13 round 34): shares the idle check's days.
      // Shelved loaners and spares are left out on purpose: they are meant to sit.
      var kind = d.role === 'lab station' || d.role === 'kiosk' ? d.role : d.role === 'assigned' && !c && w ? 'Windows laptop' : '';
      // Round 34 left shelved loaners out "(to confirm)": their own check, off by default.
      if (/loaner$/.test(d.role) && !d.lent && !d.repair && (c || w) && (!used || days(used, today) >= idleN)) {
        add('unusedLoaner', d, Audit.roleText(d) + ' ' + d.serial + (used ? ' was last ' + (c ? 'active ' : 'seen by PDQ ') + used + ', ' + days(used, today) + ' days ago.' : ' has no active day.'), []);
      }
      if (kind && (c || w) && (!used || days(used, today) >= idleN)) {
        add('unused', d, (kind === 'Windows laptop' ? (w.hostname + ' (' + d.serial + (d.person ? ', ' + who(d.person) : '') + ')') : Audit.roleText(d) + ' ' + d.serial) +
          (used ? ' was last ' + (c ? 'active ' : 'seen by PDQ ') + used + ', ' + days(used, today) + ' days ago.' : ' has no active day.'), []);
      }
      // Register: the person and the device don't fit; school and grade (the OU wins, T13 note 1).
      if (d.role === 'assigned' && p && !techs[d.person]) {
        var staffOu = c && /\/(Faculty|Staff|Admin)/i.test(c.orgUnit || ''), studentOu = c && /\/Students\/\d{4}$/.test(c.orgUnit || '');
        var windows = !c && w;
        if (p.role === 'student' && (windows || staffOu)) {
          add('dontFit', d, who(d.person) + ' is a student but holds ' + (windows ? 'Windows laptop ' + w.hostname + ' (' + d.serial + ')' : 'staff Chromebook ' + d.serial + ' (' + Audit.ou(c.orgUnit) + ')') +
            '. Students use Windows only in the high school labs; hide this for an IEP exception.', [], { id: 'dontFit:' + d.serial });
        } else if (p.role === 'staff' && studentOu) {
          add('dontFit', d, who(d.person) + ' is staff but holds ' + d.serial + ', which sits in a student class-year OU (' + Audit.ou(c.orgUnit) + ').', [], { id: 'dontFit:' + d.serial });
        }
        if (p.role === 'student' && p.transition !== 'yes' && Core.GRADES[d.school]) {
          var ouM = /^\/(NES|NPS|NHS)\/Students\/(\d{4})$/.exec(p.orgUnit || '');
          var pSchool = ouM ? ouM[1] : p.school, pGrade = ouM ? Core.gradeFromClassYear(Number(ouM[2]), Core.schoolYearEnd(today)) : p.grade;
          var gn = pGrade === 'K' ? 0 : Number(pGrade);
          var iiqSays = ouM && p.schoolSource === 'IIQ' && p.school !== pSchool ? 'IIQ says ' + p.school + '; the Google OU wins. Update IIQ by hand.' : '';
          if (pGrade !== '' && pGrade !== null && !isNaN(gn) && gn > Core.GRADES[d.school][1]) {
            add('outgrown', d, who(d.person) + ' is in grade ' + pGrade + ' but still holds ' + d.school + ' device ' + d.serial + '. Collect it, then unassign it.',
              [{ label: 'Unassign (it becomes a spare)', past: 'Unassigned', fn: 'unassignDevice', args: [d.serial] }], { id: 'outgrown:' + d.serial, facts: iiqSays || undefined });
          } else if (pSchool && pSchool !== d.school && Core.GRADES[pSchool]) {
            add('otherSchool', d, who(d.person) + ' is at ' + pSchool + ', but ' + d.serial + ' belongs to ' + d.school + ' in the record.',
              [{ label: 'Move ' + d.serial + ' to ' + pSchool + ' in the record', past: 'Moved', fn: 'editDevice', args: [d.serial, { school: pSchool }, {}] }],
              { id: 'otherSchool:' + d.serial, facts: iiqSays || undefined });
          }
        }
      }
      // Register: the assigned address has no Google account at all.
      if (d.person && !p && peopleRows.length) {
        var stem = String(d.person).split('@')[0].replace(/\d+$/, '');
        var now = peopleRows.filter(function (q) { return q.suspended !== 'yes' && String(q.email).split('@')[0].replace(/\d+$/, '') === stem; });
        if (now.length === 1) {
          add('noAccount', d, d.serial + ' is assigned to ' + d.person + ', which is no longer an account; it is probably ' + who(now[0].email) + ' (' + now[0].email + '), whose email changed.',
            [{ label: 'Assign to ' + now[0].email, past: 'Assigned', fn: 'assignDevice', args: [d.serial, now[0].email] },
              { label: 'Unassign (it becomes a spare)', past: 'Unassigned', fn: 'unassignDevice', args: [d.serial] }], { other: now[0].email });
        } else {
          var left = find(d.person);
          add('noAccount', d, d.serial + ' is assigned to ' + (left ? who(d.person) + ' (' + d.person + '), who left the user list on ' + left.removed : d.person + ', which has no Google account: deleted, or typed wrong') + '.',
            [{ label: 'Unassign (it becomes a spare)', past: 'Unassigned', fn: 'unassignDevice', args: [d.serial] }]);
        }
      }
      // Register "record-only": neither Google Admin nor PDQ has it. Devices only
      // Meraki sees (a MAC in the record), equipment and panels are left out.
      var added = addedOn[d.serial], addedDay = added ? String(added.when).slice(0, 10) : '';
      if (!c && !w && !pdq[String(d.serial).toUpperCase()] && !d.mac && copiesRan && !Audit.untracked(d) && !(added && Audit.weekdays(addedDay, today) < on.recordOnly.n)) {
        add('recordOnly', d, Audit.roleText(d) + ' ' + d.serial + (d.model ? ' (' + d.model + ')' : '') + (d.person ? ', ' + who(d.person) + ',' : '') +
          (added ? ' was ' + (added.action === 'Import' ? 'imported' : 'added') + ' on ' + addedDay + ' but has not enrolled in Google Admin or checked in to PDQ since: not set up yet, or a typo in the serial.'
            : ' is in the record, but neither Google Admin nor PDQ has it: a typo in the serial, or a device that is gone.'),
          [{ label: 'Delete (' + (added ? 'not here' : 'gone') + ')', past: 'Deleted', fn: 'deleteDevice', args: [d.serial, 'other: ' + (added ? 'never enrolled after it was added' : 'gone, not in Google Admin or PDQ')] }], { facts: '' });
      }
      // T46: a spare is not managed in PDQ. A Chromebook (in Google Admin) is out of this check.
      if (d.role === 'spare' && w && !c) {
        add('spareInPdq', d, 'Spare ' + d.serial + ' is not a Chromebook, and PDQ still lists it as ' + w.hostname + '. A spare is not managed in PDQ.',
          [{ label: 'Change role…', past: 'Role changed', fn: 'fillDevice', ask: 'fill', need: ['role', 'room'], noRoles: ['spare', 'assigned'],
              roomNeeded: !!Core.roomWhy(d, w), args: [d.serial, {}, {}] },
            { label: 'Remove it from PDQ…', manual: 'PDQ can only be changed in PDQ Connect (’Gansett only reads it). Find ' + d.serial + ' there and delete the device. ' +
              'This finding goes away after the next nightly PDQ copy no longer lists it.' }]);
      }
      // T46: school and role are required; a kiosk, equipment and a desktop need a room.
      var lacks = [];
      if (!d.school) lacks.push('school');
      if (!d.role) lacks.push('role');
      var roomFor = !Core.cleanRoom(d.room) && Core.roomWhy(d, w);
      if (roomFor) lacks.push('room (a ' + roomFor + ' needs one)');
      if (lacks.length) {
        add('incomplete', d, d.serial + (d.model ? ' (' + d.model + ')' : '') + ' has no ' + lacks.join(', no ') + '.',
          [{ label: 'Fill in…', past: 'Filled in', fn: 'fillDevice', ask: 'fill', roomNeeded: !!roomFor, noRoles: ['assigned'],
              need: (!d.school ? ['school'] : []).concat(!d.role ? ['role'] : []).concat(roomFor ? ['room'] : []), args: [d.serial, {}, {}] }]);
      }
      if (!c) return;
      if (c.status === 'DEPROVISIONED') {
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
          c.lastSync.slice(0, 16).replace('T', ' ') + ', after it was first seen disabled on ' + c.disabledSeen.slice(0, 10) + '.', [],
          { facts: mk && mk.lastSeen ? 'Meraki: ' + mk.network + (mk.ap ? ', ' + mk.ap : '') + ', ' + mk.lastSeen.slice(0, 16).replace('T', ' ') : 'Google Admin: last IP ' + (c.lastIp || 'unknown') + (c.wanIp ? ', public IP ' + c.wanIp : '') });
      }

      var want = Plan.gadminTarget(d, person);
      var ouWrong = !!(want.orgUnitPath && c.orgUnit && c.orgUnit !== want.orgUnitPath);
      if (ouWrong) {
        var ouDone = lastDone[d.serial] && lastDone[d.serial].orgUnitPath;
        var byHandOu = ouDone && ouDone['new'] === want.orgUnitPath ? ' Moved by hand: the tool put it there on ' + String(ouDone.when).slice(0, 10) + '.' : '';
        add('ou', d, d.serial + ' (' + who(d.person) + ') sits in ' + Audit.ou(c.orgUnit) + '; the class-year OU is ' + Audit.ou(want.orgUnitPath) + '.' + byHandOu,
          [{ label: 'Move to ' + Audit.ou(want.orgUnitPath), past: 'Moved to ' + Audit.ou(want.orgUnitPath), fn: 'resyncDevice', args: [d.serial] }]);
      }
      var ouSchool = String(c.orgUnit || '').split('/')[1] || '';
      if (!ouWrong && Core.SCHOOLS.indexOf(ouSchool) >= 0 && ouSchool !== d.school && !/transition|ood/i.test(c.orgUnit)) {
        add('school', d, d.serial + ' is at ' + d.school + ' in the record but sits in ' + Audit.ou(c.orgUnit) + ' in Google Admin.', []);
      }

      var named = Audit.namedUser(c.annotatedUser, peopleRows, techs);
      if (named && named !== d.person) {
        add('annotated', d, 'Google Admin names ' + who(named) + ' on ' + d.serial + '; the record says ' + (d.person ? who(d.person) : 'nobody (' + Audit.roleText(d) + ')') + '.',
          [{ label: 'Write the record to Google Admin', past: 'Written', fn: 'resyncDevice', args: [d.serial] }].concat(
            byEmail[named] ? [{ label: 'Assign to ' + nameOf(named), past: 'Assigned to ' + nameOf(named).split(' ')[0], fn: 'assignDevice', args: [d.serial, named] }] : []),
          { other: named });
      }

      if (c.status === 'ACTIVE' && !waitingNow[d.serial] && !(d.person && !p)) {
        var done = lastDone[d.serial];
        var fieldsOf = { annotatedUser: 'annotatedUser', annotatedLocation: 'annotatedLocation', annotatedAssetId: 'assetId' };
        var behind = [], byHand = [];
        Object.keys(fieldsOf).forEach(function (f) {
          if (f === 'annotatedUser' && named && named !== d.person) return; // the "names a different user" check
          var has = String(c[fieldsOf[f]] || ''), wantV = String(want[f] || '');
          if (has === wantV) return;
          if (!done) return;
          // The tool writes only fields that differ, so a field it never wrote matched
          // at the last write. The Asset ID follows the record alone: a change is by hand.
          // The user and location follow the person, whose name, grade or school can move.
          if (done[f] ? String(done[f]['new']) !== has : f === 'annotatedAssetId') byHand.push({ field: f, has: has, wrote: done[f] ? String(done[f]['new']) : '' });
          else behind.push({ field: f, has: has, want: wantV });
        });
        var anyDiff = !done && Object.keys(fieldsOf).some(function (f) {
          return !(f === 'annotatedUser' && named && named !== d.person) && String(c[fieldsOf[f]] || '') !== String(want[f] || '');
        });
        if (anyDiff) (neverWritten[d.school] = neverWritten[d.school] || []).push(d.serial);
        if (behind.length) {
          add('behind', d, 'Google Admin is behind the record on ' + d.serial + (d.person ? ' (' + who(d.person) + ')' : '') + ': ' + behind.map(function (x) {
            return Audit.FIELD_NAMES[x.field] + ' "' + x.has + '" should be "' + x.want + '"';
          }).join('; ') + '.', [{ label: 'Write the record to Google Admin', past: 'Written', fn: 'resyncDevice', args: [d.serial] }], { id: 'behind:' + d.serial });
        }
        var typed = Plan.deviceNotesPart(c.notes);
        if (done && done.notes && String(done.notes['new']) !== String(c.notes || '') && typed !== String(d.notes || '')) {
          byHand.push({ field: 'notes', has: typed, wrote: Plan.deviceNotesPart(done.notes['new']) });
        }
        if (byHand.length) {
          var fixes = [{ label: 'Put it back from the record', past: 'Put back', fn: 'resyncDevice', args: [d.serial] }];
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
        add('lost', gone, who(latest) + '’s ' + gone.serial + ' is disabled in Google Admin (lost); they use spare ' + d.serial + ' (' + c.activeDays + ' active days).',
          [{ label: 'Give them ' + d.serial + ' (theirs becomes a spare)', past: 'Given', fn: 'assignDevice', args: [d.serial, latest, { others: 'spare' }], serials: [d.serial, gone.serial] },
            { label: 'Delete ' + gone.serial + ' (lost)', past: 'Deleted', fn: 'deleteDevice', args: [gone.serial, 'lost: disabled in Google Admin'] }],
          { id: 'lost:' + gone.serial, other: latest });
      } else if (d.role === 'spare' && Number(c.activeDays) >= on.spare.n && byEmail[latest] && !techs[latest]) {
        add('spare', d, 'Spare ' + d.serial + ' has been used on ' + c.activeDays + ' days, last by ' + who(latest) + '.',
          [{ label: 'Assign to ' + nameOf(latest), past: 'Assigned to ' + nameOf(latest).split(' ')[0], fn: 'assignDevice', args: [d.serial, latest] }],
          { other: latest });
      }
      if (d.role === 'assigned' && on.idle && (!c.lastActive || days(c.lastActive, today) >= on.idle.n)) {
        add('idle', d, d.serial + ' (' + who(d.person) + ') ' + (c.lastActive ? 'was last active ' + c.lastActive + ', ' + days(c.lastActive, today) + ' days ago.' : 'has no active day in Google Admin.'), []);
      }
    });

    // T13 answer 2 (5 days) and round 34: a student with no assigned device who
    // has signed in on N days of the usage history, so is here and borrowing.
    // Grades that never get their own device (T27) never sign in on one, so stay quiet.
    if (on.nodevice) {
      var daysOf = {}, useOf = {};
      usage.forEach(function (u) {
        (daysOf[u.user] = daysOf[u.user] || {})[u.date] = true;
        var m = useOf[u.user] = useOf[u.user] || {};
        m[u.serial] = (m[u.serial] || 0) + 1;
      });
      var bySerialD = Views.byKey(devices, 'serial');
      peopleRows.forEach(function (p) {
        if (p.role !== 'student' || p.suspended === 'yes' || assignedTo[p.email] || techs[p.email]) return;
        if (!Audit.getsDevice(p)) return;
        var n = Object.keys(daysOf[p.email] || {}).length;
        if (n < on.nodevice.n) return;
        var most = Object.keys(useOf[p.email]).sort(function (a, b) { return useOf[p.email][b] - useOf[p.email][a]; })[0];
        var md = bySerialD[most];
        var free = md && md.role !== 'assigned' && !md.repair && !md.lent;
        var fixes = [];
        if (free) fixes.push({ label: 'Give ' + most + ' to ' + nameOf(p.email), past: 'Given to ' + nameOf(p.email).split(' ')[0], fn: 'assignDevice', args: [most, p.email] });
        fixes.push({ label: 'Assign…', past: 'Assigned', fn: 'assignDevice', args: ['', p.email], pick: { school: p.school, name: nameOf(p.email) } });
        add('nodevice', { person: p.email, school: p.school }, who(p.email) + ' has no assigned device but signed in on ' + n + ' days of the last ' + Copies.USAGE_DAYS + '.', fixes,
          { id: 'nodevice:' + p.email, facts: 'Used ' + most + (md ? ' (' + Audit.roleText(md) + (md.person ? ', ' + who(md.person) + '’s' : '') + ')' : ' (not in the record)') + ' most: ' + useOf[p.email][most] + ' days.' });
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
        add('swap', a, who(a.person) + ' and ' + who(b.person) + ' use each other’s devices: ' + a.serial + ' and ' + b.serial + '.',
          [{ label: 'Swap them in the record', past: 'Swapped', fn: 'swapDevices', args: [a.serial, b.serial], serials: [a.serial, b.serial] }],
          { id: 'swap:' + a.serial + '+' + b.serial, devices: [a.serial, b.serial], other: b.person });
        return;
      }
      if (s.ring) {
        var ring = s.ring.map(function (r) { return r.device.serial; }).sort();
        if (b.serial !== ring[0]) return; // one finding per triangle; it replaces the three wrong-device findings
        var moves = s.ring.map(function (r) { return { serial: r.device.serial, person: r.user }; });
        add('swap', b, 'Triangle swap: ' + s.ring.map(function (r) {
          return who(r.user) + ' uses ' + r.device.serial + ' (' + who(r.device.person) + '’s)';
        }).join('; ') + '.',
          [{ label: 'Triangle swap in the record', past: 'Swapped', fn: 'triangleSwap', args: [moves, {}], serials: ring }],
          { id: 'swap:' + ring.join('+'), devices: ring });
        return;
      }
      add('wrong', { serial: b.serial, person: s.email, school: b.school },
        who(s.email) + ' has used ' + b.serial + ' on ' + s.days + ' of its last ' + s.of + ' days; it is ' + (b.person ? who(b.person) + '’s' : Audit.roleText(b)) +
        '. Their own: ' + (s.own.length ? s.own.map(function (d) { return d.serial; }).join(', ') : 'none') + (s.cycle > 2 ? ' (part of a ' + s.cycle + '-way swap).' : '.'),
        [{ label: 'Give ' + b.serial + ' to ' + nameOf(s.email) + (s.own.length ? ' (theirs becomes a spare)' : ''), past: 'Given to ' + nameOf(s.email).split(' ')[0],
          fn: 'assignDevice', args: [b.serial, s.email, { others: 'spare' }], serials: [b.serial].concat(s.own.map(function (d) { return d.serial; })) }],
        { id: 'wrong:' + s.email, other: b.person, facts: b.person ? 'Owner ' + who(b.person) + ': ' +
          (byEmail[b.person] && byEmail[b.person].suspended === 'yes' ? 'Google account deactivated; ' : '') +
          (lastUse[b.person] ? 'last used ' + (lastUse[b.person].serial === b.serial ? 'this device' : lastUse[b.person].serial) + ' on ' + lastUse[b.person].date : 'no recorded use in ' + Copies.USAGE_DAYS + ' days') + '.' : undefined });
    });

    devices.forEach(function (d) {
      var w = pdq[d.serial];
      if (!w || d.role !== 'assigned' || !d.person || !w.lastUser || /,/.test(w.lastUser)) return;
      var other = staffByUser[w.lastUser];
      if (!other || other === d.person || !byEmail[d.person] || byEmail[d.person].role !== 'staff') return;
      add('pdqUser', d, w.hostname + ' (' + d.serial + ') was last used by ' + who(other) + '; the record says ' + who(d.person) + '.',
        [{ label: 'Assign to ' + nameOf(other), past: 'Assigned to ' + nameOf(other).split(' ')[0], fn: 'assignDevice', args: [d.serial, other] }], { other: other });
    });

    // T16: the hostname's surname and school prefix, as checks (the record wins).
    var staffByLast = {};
    peopleRows.forEach(function (p) {
      if (p.role !== 'staff' || p.suspended === 'yes') return;
      var k = Audit.letters(p.lastName);
      (staffByLast[k] = staffByLast[k] || []).push(p.email);
    });
    var pdqUserDone = {};
    out.forEach(function (f) { if (f.check === 'pdqUser') pdqUserDone[f.serial] = true; });
    devices.forEach(function (d) {
      var w = pdq[d.serial];
      if (!w || !w.hostname) return;
      var pre = (/^(NPS|NHS|NES|CO)/i.exec(w.hostname) || [])[1];
      if (pre && pre.toUpperCase() !== d.school) {
        add('pdqSchool', d, w.hostname + ' (' + d.serial + ') is named for ' + pre.toUpperCase() + ', but the record has it at ' + d.school + '.',
          [{ label: 'Move it to ' + pre.toUpperCase() + ' in the record', past: 'Moved', fn: 'editDevice', args: [d.serial, { school: pre.toUpperCase() }, {}] }], { id: 'pdqSchool:' + d.serial });
      }
      var tok = Audit.hostSurname(w.hostname);
      var cands = Object.keys(staffByLast).filter(function (k) { return k.length >= 4 && Audit.nameMatches(w.hostname, k) === true; })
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
      if (!p || pdqUserDone[d.serial] || Audit.nameMatches(w.hostname, p.lastName) !== false) return;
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

    // T31: Meraki clients nobody claims, from the nightly copy, checked again
    // against today's MACs (a tech may have added one since).
    if (on.merakiUnclaimed) {
      var knownNow = Audit.knownMacs();
      Store.read('Meraki_Unclaimed').forEach(function (m) {
        if (!Audit.unclaimed(m, knownNow)) return;
        var sch = Core.SCHOOLS.indexOf(String(m.network).toUpperCase()) >= 0 ? String(m.network).toUpperCase() : '';
        var what = m.description || ((m.manufacturer || 'A') + ' device');
        add('merakiUnclaimed', { school: sch }, what + ' (' + m.mac + (m.manufacturer && m.description ? ', ' + m.manufacturer : '') + ') is on the ' + m.network + ' network' +
          (m.ssid ? ' (' + m.ssid + ')' : m.switchport ? ' (switch port ' + m.switchport + ')' : '') + ', last seen ' + String(m.lastSeen).slice(0, 10) +
          ': no device in the record, Google Admin or PDQ has this MAC.',
          sch ? [{ label: 'Add as equipment…', past: 'Added', fn: 'addDevice', ask: 'fill', need: ['serial', 'room'], roomNeeded: true, room: m.description || '',
            args: [{ serial: '', school: sch, role: 'equipment', model: String((m.manufacturer || '') + (m.os ? ' (' + m.os + ')' : '')).trim(), room: m.description || '', mac: m.mac }] }] : [],
          { id: 'merakiUnclaimed:' + m.mac, facts: 'Meraki: first seen ' + String(m.firstSeen).slice(0, 10) + (m.ip ? ', IP ' + m.ip : '') + (m.os ? ', ' + m.os : '') });
      });
    }

    Object.keys(pdq).forEach(function (serial) {
      var w = pdq[serial];
      if (inRecord[serial] || deleted[serial]) return;
      var s = (/^(NPS|NHS|NES|CO)/i.exec(w.hostname || '') || [])[1];
      s = s ? s.toUpperCase() : '';
      var known = Core.SCHOOLS.indexOf(s) >= 0;
      add('pdqMissing', { serial: serial, school: known ? s : '' }, w.hostname + ' (' + serial + ', ' + (w.model || 'Windows') + ') is in PDQ but not in the record' +
        (w.lastUser ? '; last used by ' + w.lastUser : '') + '.',
        known ? [{ label: 'Add ' + serial + ' as…', past: 'Added', fn: 'addDevice', ask: 'fill', need: ['role', 'room'], noRoles: ['spare', 'assigned'],
          roomNeeded: Core.isDesktopChassis(w.chassis), args: [{ serial: serial, school: s, model: w.model }] }] : []);
    });
    Object.keys(g).forEach(function (serial) {
      var c = g[serial];
      if (inRecord[serial] || deleted[serial] || c.status === 'DEPROVISIONED') return;
      var s = String(c.orgUnit || '').split('/')[1] || '';
      var known = Core.SCHOOLS.indexOf(s) >= 0;
      add('missing', { serial: serial, school: known ? s : '' }, serial + ' (' + (c.model || 'ChromeOS') + ') is in Google Admin under ' + Audit.ou(c.orgUnit) + ' but not in the record' +
        (c.latestUser && byEmail[c.latestUser] ? '; last used by ' + who(c.latestUser) : '') + '.',
        known ? [{ label: 'Add ' + serial + ' as a spare', past: 'Added', fn: 'addDevice', args: [{ serial: serial, school: s, role: 'spare', model: c.model }] }] : []);
    });
    // Register "number-move": a deprovisioned device still carries a number (in the record,
    // or as its Google Admin Asset ID), and exactly one unnumbered device of the same kind
    // in the same OU came into use in the last 14 days: its replacement.
    Object.keys(g).forEach(function (serial) {
      var c = g[serial];
      if (c.status !== 'DEPROVISIONED') return;
      var old = inRecord[serial];
      var number = old ? old.number : c.assetId;
      var sch = old ? old.school : String(c.orgUnit || '').split('/')[1] || '';
      if (!number || Core.SCHOOLS.indexOf(sch) < 0) return;
      if (!old && devices.some(function (x) { return x.school === sch && x.number === number; })) return;
      var cands = devices.filter(function (x) {
        var cx = g[x.serial];
        return x.school === sch && !x.number && (!old || x.role === old.role) && cx && cx.status === 'ACTIVE' && cx.orgUnit === c.orgUnit &&
          cx.lastActive && days(cx.lastActive, today) <= 14;
      });
      if (cands.length !== 1) return;
      var nw = cands[0], give = 'Give ' + number + ' to ' + nw.serial;
      add('numberMove', old || { serial: serial, school: sch, person: '' }, nw.role + ' ' + number + ' was replaced: ' + serial + ' is deprovisioned' +
        (old ? '' : ' (its Google Admin Asset ID is ' + number + ')') + ' and ' + nw.serial + ' is new in ' + Audit.ou(c.orgUnit) + ', in use, with no number. ' + give + '.',
        [{ label: give, past: 'Given', fn: 'setNumber', args: [nw.serial, number, { move: true }], serials: old ? [serial, nw.serial] : [nw.serial] }],
        { id: 'numberMove:' + serial });
    });

    // Register: a failed or old nightly copy makes every finding from it suspect.
    if (on.copyOld) {
      Copies.NAMES.forEach(function (n) {
        var s = Copies.status(n);
        if (s.state === 'running' || (s.state !== 'failed' && !s.stale)) return;
        var last = s.lastGood ? s.lastGood.slice(0, 16).replace('T', ' ') : '';
        add('copyOld', { serial: '', person: '', school: school }, 'The ' + s.label + ' copy ' +
          (s.state === 'failed' ? 'failed' + (last ? '; the last good copy is from ' + last : ' and has never worked') : last ? 'is out of date: the last good copy is from ' + last : 'has never run') +
          '. Findings that use it may be out of date.', [],
          { id: 'copyOld:' + n, facts: (s.error ? s.error + '. ' : '') + 'Management → Status has a Run now button.' });
      });
    }

    // Register: one student is the recent user of a library loaner and a repair loaner.
    if (on.twoLoaners) {
      var loansOf = {};
      devices.forEach(function (d) {
        if (d.role !== 'library loaner' && d.role !== 'repair loaner') return;
        var c = g[d.serial];
        var lentTo = (/^to ([^;\s]+)/.exec(d.lent || '') || [])[1];
        var u = lentTo || (c && c.latestUser && c.lastActive && days(c.lastActive, today) <= 7 ? c.latestUser : '');
        if (u && byEmail[u] && byEmail[u].role === 'student') (loansOf[u] = loansOf[u] || {})[d.role] = d;
      });
      Object.keys(loansOf).forEach(function (u) {
        var l = loansOf[u];
        if (!l['library loaner'] || !l['repair loaner']) return;
        add('twoLoaners', { person: u, school: byEmail[u].school }, who(u) + ' holds two loaners: ' + Audit.roleText(l['library loaner']) + ' ' + l['library loaner'].serial +
          ' and ' + Audit.roleText(l['repair loaner']) + ' ' + l['repair loaner'].serial + '.', [],
          { id: 'twoLoaners:' + u, devices: [l['library loaner'].serial, l['repair loaner'].serial] });
      });
    }

    // Register: a deleted lost device that Meraki saw after the deletion.
    Object.keys(deleted).forEach(function (serial) {
      var a = deleted[serial], mk = meraki[serial];
      if (inRecord[serial] || !/^lost/i.test(a.reason || '') || !mk || !mk.lastSeen || mk.lastSeen <= String(a.deleted)) return;
      add('lostOnline', { serial: serial, school: a.school }, 'Lost device ' + serial + ' (deleted ' + String(a.deleted).slice(0, 10) + ') was on the ' + mk.network + ' network on ' +
        mk.lastSeen.slice(0, 16).replace('T', ' ') + (mk.ap ? ', near ' + mk.ap : '') + '.', [], { facts: 'Meraki: ' + (mk.ssid || 'wired') + ', MAC ' + mk.mac });
    });

    // Register: a GAdmin write saved as refused or unknown that Google Admin still lacks.
    if (on.earlierChange) {
      var waitingS = Views.byKey(Store.read('Waiting'), 'serial');
      var lastW = {};
      Store.findLogRows(Audit.LOG_COLS, function (r) {
        // Notes carry the history line, which a rewrite from the record does not resend.
        if (r.system !== 'GAdmin' || !Actions.COPY_FIELD[r.field] || r.field === 'notes') return false;
        var k = r.serial + ' ' + r.field;
        if (!lastW[k] || r.when >= lastW[k].when) lastW[k] = r;
        return false;
      });
      var notLanded = {};
      Object.keys(lastW).forEach(function (k) {
        var r = lastW[k], c = g[r.serial];
        if ((r.result !== 'refused' && r.result !== 'unknown') || !inRecord[r.serial] || waitingS[r.serial] || !c) return;
        if (String(c[Actions.COPY_FIELD[r.field]] || '') === String(r['new'] || '')) return; // it landed after all
        (notLanded[r.serial] = notLanded[r.serial] || []).push(r);
      });
      Object.keys(notLanded).forEach(function (serial) {
        add('earlierChange', inRecord[serial], 'An earlier change to ' + serial + ' may not have reached Google Admin: ' + notLanded[serial].map(function (r) {
          return Audit.FIELD_NAMES[r.field] + ' (' + r.result + ', ' + String(r.when).slice(0, 10) + ')';
        }).join(', ') + '. Google Admin still has another value.',
          [{ label: 'Write the record to Google Admin', past: 'Written', fn: 'resyncDevice', args: [serial] }], { id: 'earlierChange:' + serial });
      });
    }

    // Register: people with a device who stopped signing in; IIQ gaps; retained students.
    if (on.lastLogin) {
      Object.keys(assignedTo).forEach(function (email) {
        var p = byEmail[email];
        if (!p || p.suspended === 'yes' || techs[email] || !p.lastLogin) return;
        var k = Audit.weekdays(p.lastLogin.slice(0, 10), today);
        if (k < on.lastLogin.n) return;
        add('lastLogin', { person: email, school: p.school }, who(email) + ' has not signed in to Google since ' + p.lastLogin.slice(0, 10) + ' (' + k + ' weekdays) but still has ' +
          assignedTo[email].map(function (d) { return d.serial; }).join(', ') + '. They may have left without the account being suspended.', [],
          { id: 'lastLogin:' + email, devices: assignedTo[email].map(function (d) { return d.serial; }) });
      });
    }
    var iiqOn = peopleRows.some(function (p) { return p.inIiq === 'yes'; });
    var iiqGaps = {};
    var idLength = function (p) { // the District settings' digits for this person's kind of ID
      var key = p.role === 'student' ? 'studentDigits' : 'staffDigits';
      return p.secondId && !District.fits(key, p.secondId) ? String(p.secondId).length + '-digit ' + (p.role === 'student' ? 'number' : 'staff ID') + ', not ' + District.get().values[key] : '';
    };
    peopleRows.forEach(function (p) {
      if (iiqOn && p.role === 'staff' && p.suspended !== 'yes' && p.inIiq === 'yes' && idLength(p)) {
        (iiqGaps[p.school || ''] = iiqGaps[p.school || ''] || []).push(p);
      }
      if (p.role !== 'student' || p.suspended === 'yes' || techs[p.email]) return;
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

    // Register: from June to September, every class-year OU next year needs.
    var ouPaths = Views.byKey(Store.read('OU_Copy'), 'path');
    var month = Number(today.slice(5, 7));
    if (on.classOu && Object.keys(ouPaths).length && month >= 6 && month <= 9) {
      var nextEnd = Core.schoolYearEnd(today) + (month >= 7 ? 0 : 1);
      Object.keys(Core.GRADES).forEach(function (s) {
        for (var gr = Core.GRADES[s][0]; gr <= Core.GRADES[s][1]; gr++) {
          var cy = Core.classYearFromGrade(gr, nextEnd), path = '/' + s + '/Students/' + cy;
          if (ouPaths[path]) continue;
          add('classOu', { serial: '', person: '', school: s }, 'Google Admin has no ' + path.slice(1) + ' OU. The class of ' + cy + ' (grade ' + (gr || 'K') + ' at ' + s +
            ' next school year) needs it, or rollover cannot move their devices. Ask a super admin to create it.', [], { id: 'classOu:' + path, facts: '' });
        }
      });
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

    // Register: deleted from the record, but Google Admin still shows it ACTIVE.
    Object.keys(deleted).forEach(function (serial) {
      var a = deleted[serial], c = g[serial];
      if (inRecord[serial] || !c || c.status !== 'ACTIVE') return;
      add('deletedActive', { serial: serial, school: a.school }, serial + ' was deleted from the record on ' + String(a.deleted).slice(0, 10) + ' (' + a.reason +
        '), but Google Admin shows it ACTIVE: the deprovision did not take, or it was enrolled again.', []);
    });

    // Register: PDQ checks on the name, the last user and the serial.
    var byNumber = {};
    peopleRows.forEach(function (p) { if (p.secondId) byNumber[String(p.secondId)] = p.email; });
    devices.forEach(function (d) {
      var w = pdq[d.serial];
      if (!w || !w.hostname) return;
      if (!/^(NPS|NHS|NES|CO)/i.test(w.hostname) && d.role !== 'server') {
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
        ' not have the tool’s annotated user, location and Asset ID in Google Admin yet (most still hold the enrolling tech’s email or an older format).',
        [{ label: 'Write ' + (list.length > 100 ? 'the first 100' : list.length === 1 ? 'it' : 'all ' + list.length), past: 'Written', fn: 'resyncDevices', args: [first, {}], serials: first }],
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
        { id: 'noAue:' + m.model, devices: here, facts: 'Type the month support ends in Management → Models, or here. Flex: Dec of the year on Google\'s certified models list.' });
    });

    var rank = { fix: 0, check: 1, info: 2 };
    out.sort(function (a, b) { return rank[a.level] - rank[b.level] || (a.serial < b.serial ? -1 : 1); });
    var names = {};
    out.forEach(function (f) { [f.person, f.other].forEach(function (e) { if (e && find(e)) names[e] = nameOf(e); }); });
    return { findings: out, flags: flags, names: names, marks: Audit.marks(out) };
  },

  // Checks that are one list for a whole school or model, not a problem with each device in it:
  // a mark on every row would bury the rows that really have something wrong.
  NO_ROW_MARK: { annotate: true, aue: true, noAue: true },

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

  // Apparent user per device: the person signed in last on at least n of its
  // last 10 recorded active days in the past 3 weeks, and on most of them
  // (60%). Technicians never count.
  apparent: function (usage, today, n, techs) {
    var since = new Date(Date.parse(today) - 21 * 86400000).toISOString().slice(0, 10);
    var by = {};
    usage.forEach(function (u) { if (u.date >= since && !techs[u.user]) (by[u.serial] = by[u.serial] || []).push(u); });
    var out = {};
    Object.keys(by).forEach(function (serial) {
      var rows = by[serial].sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 10);
      var count = {};
      rows.forEach(function (u) { count[u.user] = (count[u.user] || 0) + 1; });
      var top = Object.keys(count).sort(function (a, b) { return count[b] - count[a]; })[0];
      if (count[top] >= n && count[top] / rows.length >= 0.6) out[serial] = { user: top, days: count[top], of: rows.length };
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
  namedUser: function (text, peopleRows, techs) {
    text = String(text || '').trim();
    if (!text) return '';
    var m = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/.exec(text);
    if (m) {
      var email = m[0].toLowerCase();
      if (techs[email]) return '';
      return peopleRows.some(function (p) { return p.email === email; }) ? email : '';
    }
    var name = text.replace(/\s*\(.*$/, '').trim().toLowerCase();
    var hits = peopleRows.filter(function (p) { return (p.firstName + ' ' + p.lastName).trim().toLowerCase() === name; });
    return hits.length === 1 ? hits[0].email : '';
  },

  hide: function (tech, findingId, note, days) {
    days = Math.max(0, Math.min(365, Math.floor(Number(days) || 0)));
    var until = days ? new Date(now_().getTime() + days * 86400000).toISOString().slice(0, 10) : '';
    findingId = String(findingId || '').slice(0, 100);
    if (!/^[a-zA-Z]+:/.test(findingId)) throw Debug.userError('That is not a finding.');
    var tx = Store.tx(tech.email, 'Hide finding');
    tx.append('Audit_Hidden', { findingId: findingId, tech: tech.email, when: tx.when, note: String(note || '').slice(0, 300), until: until });
    tx.log({ serial: findingId.split(':')[1] || '', system: 'Setting', field: 'hidden finding', old: '', 'new': findingId + (until ? ' until ' + until : '') });
    Store.withLock(function () { Store.commit(tx); });
    return { ok: true };
  },

  // T13, per-person exceptions: hide one check for one person on every device,
  // now and later (an IEP student allowed a Windows laptop, a teacher who works
  // on two Chromebooks). Stored in Audit_Hidden as "person:<check>:<email>";
  // Unhide on any of its findings removes it.
  hideForPerson: function (tech, check, person, note, days) {
    check = String(check || '');
    person = String(person || '').trim().toLowerCase();
    var c = Audit.CHECKS.filter(function (x) { return x.id === check; })[0];
    if (!c) throw Debug.userError('That is not an Audit check.');
    if (!/^[^@\s:]+@[^@\s:]+$/.test(person)) throw Debug.userError('That finding is not about one person.');
    days = Math.max(0, Math.min(365, Math.floor(Number(days) || 0)));
    var until = days ? new Date(now_().getTime() + days * 86400000).toISOString().slice(0, 10) : '';
    var id = 'person:' + check + ':' + person;
    if (Store.read('Audit_Hidden').some(function (h) { return h.findingId === id; })) return { ok: true };
    var tx = Store.tx(tech.email, 'Hide for a person');
    tx.append('Audit_Hidden', { findingId: id, tech: tech.email, when: tx.when, note: String(note || '').slice(0, 300), until: until });
    tx.log({ person: person, system: 'Setting', field: 'hidden for a person', old: '', 'new': c.label + (until ? ' until ' + until : '') + (note ? ': ' + String(note).slice(0, 300) : '') });
    Store.withLock(function () { Store.commit(tx); });
    return { ok: true };
  },

  unhide: function (tech, findingId) {
    var rows = Store.read('Audit_Hidden').filter(function (h) { return h.findingId === findingId; });
    if (!rows.length) return { ok: true };
    var tx = Store.tx(tech.email, 'Unhide finding');
    rows.forEach(function (h) { tx.del('Audit_Hidden', h._row); });
    var p = /^person:([^:]+):(.+)$/.exec(findingId);
    if (p) tx.log({ person: p[2], system: 'Setting', field: 'hidden for a person', old: ((Audit.CHECKS.filter(function (x) { return x.id === p[1]; })[0] || {}).label || p[1]), 'new': '' });
    else tx.log({ serial: findingId.split(':')[1] || '', system: 'Setting', field: 'hidden finding', old: findingId, 'new': '' });
    Store.withLock(function () { Store.commit(tx); });
    return { ok: true };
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
  // true / false, or null when there is nothing to compare. Windows cuts names
  // to 15 characters and NES to 7 letters, and NHS puts the first initial in
  // front, so either one being the start of the other counts as a match.
  nameMatches: function (host, lastName) {
    var tok = Audit.hostSurname(host), last = Audit.letters(lastName);
    if (tok.length < 3 || !last) return null;
    // Hyphenated or two-word surnames: the whole, or any part of 3+ letters.
    var lasts = [last].concat(String(lastName || '').split(/[\s-]+/).map(Audit.letters).filter(function (x) { return x.length >= 3 && x !== last; }));
    function m(t) { return t.length >= 3 && lasts.some(function (l) { return l.indexOf(t) === 0 || t.indexOf(l) === 0; }); }
    return m(tok) || m(tok.slice(1));
  },

  // T27: which grades get their own device, from the DEVICE_GRADES setting,
  // e.g. "NES:3-5 NPS:5-8 NHS:9-12" (K is 0). Empty: every grade, and the
  // usage evidence alone decides.
  getsDevice: function (p) {
    var raw = String(Settings.get('DEVICE_GRADES') || '').trim();
    if (!raw) return true;
    var g = String(p.grade).toUpperCase() === 'K' ? 0 : Number(p.grade);
    return raw.split(/\s+/).some(function (part) {
      var m = /^([A-Z]+):(K|\d+)(?:-(K|\d+))?$/i.exec(part);
      if (!m || m[1].toUpperCase() !== String(p.school).toUpperCase()) return false;
      var lo = m[2].toUpperCase() === 'K' ? 0 : Number(m[2]);
      var hi = m[3] === undefined ? lo : (m[3].toUpperCase() === 'K' ? 0 : Number(m[3]));
      return g >= lo && g <= hi;
    });
  },

  FIELD_NAMES: { annotatedUser: 'annotated user', annotatedLocation: 'location', annotatedAssetId: 'Asset ID', notes: 'notes', orgUnitPath: 'OU', deprovision: 'deprovision' },

  // Weekdays after `from` up to and including `to` (ISO dates).
  weekdays: function (from, to) {
    var n = 0, t = Date.parse(from + 'T12:00:00Z'), end = Date.parse(to + 'T12:00:00Z');
    while ((t += 86400000) <= end) { var wd = new Date(t).getUTCDay(); if (wd > 0 && wd < 6) n++; }
    return n;
  },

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

  // Every MAC the record, Google Admin or PDQ knows, as a set.
  knownMacs: function () {
    var k = {};
    function put(m) { m = Actions.mac(m); if (m) k[m] = true; }
    Store.read('GAdmin_Copy').forEach(function (c) { put(c.wifiMac); put(c.ethernetMac); });
    Store.read('PDQ_Copy').forEach(function (w) { put(w.mac); });
    Store.read('Devices').forEach(function (d) { put(d.mac); });
    return k;
  },

  // A Meraki client worth a finding (T31 defaults): a MAC nobody knows, not a
  // private Wi-Fi address (phones and personal laptops make those up), and not
  // on an SSID the MERAKI_SKIP_SSIDS setting names (default: guest).
  unclaimed: function (x, known) {
    var mac = Actions.mac(x.mac);
    if (!mac || known[mac]) return false;
    if (parseInt(mac.charAt(1), 16) & 2) return false;
    var skip = String(Settings.get('MERAKI_SKIP_SSIDS') || 'guest').toLowerCase().split(/[\s,]+/).filter(String);
    var ssid = String(x.ssid || '').toLowerCase();
    return !skip.some(function (w) { return ssid.indexOf(w) >= 0; });
  },

  stayLoaner: function (d) { return /^(library|sub|staff) loaner$/.test(d.role) && d.school !== 'NHS'; },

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
        record: d ? Audit.roleText(d) + ' at ' + d.school + (d.person ? ', ' + name(d.person) : '') + (d.repair ? ', in repair' : '') + (d.lent ? ', lent out' : '') : 'not in the record',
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
