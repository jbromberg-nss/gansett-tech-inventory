// The role test on one spare Chromebook (T22). jbromberg runs roleTest once in
// the real copy's script editor, signed in as the tool account, after setting
// the ROLE_TEST_* Script Properties (SETUP.md). It makes each Google Admin call
// the tool makes, through the same code (Services.gadmin()), on that one
// device, and puts every value back. Each line is PASS, FAIL, NOTE or SKIP.
// The output names no person, serial, email or MAC, so it can be pasted to an
// AI or into T22.
var RoleTest = {
  run: function () {
    var P = function (k) { return String(Settings.get(k) || '').trim(); };
    var serial = P('ROLE_TEST_SERIAL').toUpperCase();
    if (!serial) throw Debug.userError('Set ROLE_TEST_SERIAL (Project Settings → Script Properties) to the spare Chromebook\'s serial first.');
    var outside = P('ROLE_TEST_OUTSIDE_SERIAL').toUpperCase();
    var retire = P('ROLE_TEST_DEPROVISION').toUpperCase();
    var user = P('ROLE_TEST_USER').toLowerCase();
    var outsideUser = P('ROLE_TEST_OUTSIDE_USER').toLowerCase();
    var hide = [serial, outside, retire, user, outsideUser].filter(String);
    var g = Services.gadmin();
    var lines = [];

    function safe(text) {
      var s = String(text || '');
      hide.forEach(function (h) { s = s.split(h).join('[serial or email]').split(h.toLowerCase()).join('[serial or email]'); });
      return Core.scrub(s);
    }
    function line(kind, what, extra) { lines.push(kind + ' ' + what + (extra ? ': ' + safe(extra) : '')); }
    function pass(ok, what, extra) { line(ok ? 'PASS' : 'FAIL', what, extra); }
    function yes(v) { return v ? 'yes' : 'no'; }
    function has(d, k) { var v = d[k]; return Array.isArray(v) ? v.length > 0 : !!v; }
    function msg(e) { return (e && e.status ? e.status + ' ' : '') + (e && (e.reason || e.message) || e); }

    var mode = Settings.servicesMode();
    lines.push('Role test on ' + (mode === 'real' ? 'the real Google Admin' : 'the FAKE Google Admin: this proves nothing about the real role; set SERVICES to real'));

    // 1. Read the device, with the fields the copies and the Network card use.
    var d = null;
    try { d = g.getDevice(serial); } catch (e) { pass(false, 'Read the test device', msg(e)); }
    if (!d) {
      if (lines.length === 1) pass(false, 'Read the test device', 'not found: check ROLE_TEST_SERIAL, and that the role covers its OU');
      return RoleTest.finish(lines);
    }
    pass(true, 'Read the test device', 'status ' + d.status + '; recent users ' + yes(has(d, 'recentUsers')) +
      '; Wi-Fi MAC ' + yes(has(d, 'macAddress')) + '; Ethernet MAC ' + yes(has(d, 'ethernetMacAddress')) +
      '; last known network ' + yes(has(d, 'lastKnownNetwork')) + '; OU ' + yes(has(d, 'orgUnitPath')) +
      '; last sync ' + yes(has(d, 'lastSync')) + '; active time ranges ' + yes(has(d, 'activeTimeRanges')));

    // 2. The four fields the tool writes, then put back exactly as they were.
    var keep = { annotatedUser: d.annotatedUser || '', annotatedLocation: d.annotatedLocation || '', annotatedAssetId: d.annotatedAssetId || '', notes: d.notes || '' };
    var trial = { annotatedUser: 'role test', annotatedLocation: 'role test', annotatedAssetId: 'ROLE-TEST', notes: 'Written by the role test; put back at once.' };
    var same = function (dev, want) { return Object.keys(want).every(function (k) { return String(dev[k] || '') === want[k]; }); };
    try {
      g.patchDevice(serial, trial);
      var after = g.getDevice(serial);
      pass(same(after, trial), 'Write annotated user, location, Asset ID and notes', same(after, trial) ? '' : 'Google answered, but a re-read shows other values');
    } catch (e) { pass(false, 'Write annotated user, location, Asset ID and notes', msg(e)); }
    try {
      g.patchDevice(serial, keep);
      var back = g.getDevice(serial);
      pass(same(back, keep), 'Put the four fields back', same(back, keep) ? '' : 'they differ from before the test: set them by hand in Google Admin');
    } catch (e) { pass(false, 'Put the four fields back', msg(e) + ' (set them by hand in Google Admin)'); }

    // 3. An OU move there and back.
    var ou = P('ROLE_TEST_OU'), home = d.orgUnitPath;
    if (!ou) line('SKIP', 'Move to another OU and back', 'set ROLE_TEST_OU to a second OU the role covers');
    else if (ou === home) line('SKIP', 'Move to another OU and back', 'ROLE_TEST_OU is the device\'s own OU');
    else {
      var move = function (to, what) {
        try {
          var r = g.moveDevices([serial], to)[0] || {};
          var at = (g.getDevice(serial) || {}).orgUnitPath;
          pass(r.result === 'done' && at === to, what, r.result !== 'done' ? r.result + ' ' + (r.reason || '') : at !== to ? 'Google answered, but the device is elsewhere' : '');
          return at === to;
        } catch (e) { pass(false, what, msg(e)); return false; }
      };
      move(ou, 'Move to ROLE_TEST_OU');
      if (!move(home, 'Move back to its own OU')) line('NOTE', 'Move it back by hand', 'its OU before the test was ' + home);
    }

    // 4. One user, as the nightly people copy reads them.
    if (!user) line('SKIP', 'Read one user', 'set ROLE_TEST_USER to a student or staff address');
    else {
      try {
        var u = g.getUser(user);
        pass(!!u, 'Read one user', u ? 'suspended ' + yes(u.suspended) + '; OU ' + yes(!!u.orgUnitPath) + '; last login ' + yes(!!u.lastLoginTime) : 'not found: check the address, and that the role covers its OU');
      } catch (e) { pass(false, 'Read one user', msg(e)); }
    }

    // 5. Outside the grant: reading may be allowed, writing must not be.
    if (!outside) line('SKIP', 'A device outside the grant', 'set ROLE_TEST_OUTSIDE_SERIAL to one in an OU the role does not cover');
    else {
      var od = null, refused = false;
      try { od = g.getDevice(outside); } catch (e) { refused = true; line('PASS', 'Outside device refused a read', msg(e)); }
      if (!refused && !od) line('PASS', 'Outside device is not visible', '');
      if (od) {
        line('NOTE', 'Outside device is readable', 'fine if the role reads every Chromebook; writing is the check that matters');
        try {
          g.patchDevice(outside, { annotatedLocation: od.annotatedLocation || '' }); // same value: nothing changes
          pass(false, 'Outside device accepted a write (same value, nothing changed)', 'the role reaches past what was granted');
        } catch (e) { pass(true, 'Outside device refused a write', msg(e)); }
      }
    }
    if (outsideUser) {
      try {
        var ou2 = g.getUser(outsideUser);
        line(ou2 ? 'NOTE' : 'PASS', ou2 ? 'Outside user is readable' : 'Outside user is not visible', ou2 ? 'fine if the role reads every user; the tool never writes users' : '');
      } catch (e) { line('PASS', 'Outside user refused a read', msg(e)); }
    }

    // 6. Deprovisioning cannot be undone: only a device already bound for e-waste.
    if (!retire) line('SKIP', 'Deprovision', 'set ROLE_TEST_DEPROVISION to a device already bound for e-waste to try it; it cannot be undone');
    else if (retire === serial) pass(false, 'Deprovision', 'refused: ROLE_TEST_DEPROVISION must be an e-waste device, not the test device');
    else {
      try {
        var x = g.getDevice(retire);
        if (!x) pass(false, 'Deprovision', 'the e-waste device was not found');
        else if (x.status === 'DEPROVISIONED') line('SKIP', 'Deprovision', 'that device is already deprovisioned');
        else {
          g.deprovisionDevice(retire, 'retiring_device');
          var y = g.getDevice(retire);
          pass(!!y && y.status === 'DEPROVISIONED', 'Deprovision the e-waste device', 'status now ' + (y && y.status));
        }
      } catch (e) { pass(false, 'Deprovision', msg(e)); }
    }

    // 7. Reading the OUs (Organizational Units > Read). The tool never creates an OU, so nothing is created here.
    try {
      var ous = g.listOrgUnits({ orgUnitPath: '/', type: 'all' });
      var n = ((ous && ous.organizationUnits) || []).length;
      pass(n > 0, 'Read the organizational units', n ? n + ' read' : 'Google answered with no OU: check Organizational Units > Read');
    } catch (e) { pass(false, 'Read the organizational units', msg(e)); }

    // 8. Who the page runs as is checked from the page itself.
    // No quote marks: the log scrubber turns quoted words into a shape ("<text 7 chars...>"), and the owner reads this line as it is.
    line('NOTE', 'Runs as', 'next, signed in as another admin, open the page and then Management \u2192 Status: the line that says Runs as must name the tool account');
    return RoleTest.finish(lines);
  },

  finish: function (lines) {
    var count = function (k) { return lines.filter(function (l) { return l.indexOf(k + ' ') === 0; }).length; };
    lines.push(count('PASS') + ' passed, ' + count('FAIL') + ' failed, ' + count('SKIP') + ' skipped.');
    return lines.join('\n');
  }
};
