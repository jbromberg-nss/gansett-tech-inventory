// Fake GAdmin: Directory API shapes over the FakeStore (T11).
//
// - ChromeOS devices: get, list (paging, Google's query operators, OU filter),
//   patch of the four annotated fields with Google's limits, move to an OU by
//   path or ID (50 devices per call, can fail partway), deprovision.
// - Recent users and active time are worked out from usage-truth.json as of
//   FakeControl.today(), the way generate.js worked them out, so days can be
//   played forward. lastSync follows the newest usage day.
// - Users (get by email or alias, list with query), OUs (list, get, insert).
// - Failures come from FakeControl rules; state persists in the store.

var GADMIN_LIMITS_ = { annotatedUser: 100, annotatedLocation: 200, annotatedAssetId: 200, notes: 500 };
var GADMIN_MOVE_BATCH_ = 50; // chromeosdevices.moveDevicesToOu takes at most 50 devices per call
var GADMIN_DEPROVISION_REASONS_ = ['retiring_device', 'same_model_replacement', 'different_model_replacement', 'upgrade_transfer'];
var GADMIN_ACTIVE_WINDOW_DAYS_ = 30; // activeTimeRanges covers the last 30 days

function makeFakeGAdmin_(store) {
  var SYS = 'gadmin';
  function err(status, message) { return Services.error('GAdmin', status, FAKE_DEFAULT_REASONS_.gadmin[status], message); }
  function key(serial) { return String(serial == null ? '' : serial).trim().toUpperCase(); }

  // A stored device as GAdmin shows it today.
  function view(d) {
    if (!d) return null;
    var rows = store.get('usageTruth', d.serialNumber);
    if (rows) fakeApplyUsage_(d, rows, FakeControl.today());
    return d;
  }

  function findOrgUnit(ref) {
    var s = String(ref == null ? '' : ref).trim();
    if (!s) return null;
    if (/^id:/.test(s)) return store.get('gadminOrgUnits', s);
    var path = '/' + s.replace(/^\/+/, '').replace(/\/+$/, '');
    if (path === '/') return { orgUnitPath: '/', orgUnitId: 'id:03root00000000', name: '' };
    return store.all('gadminOrgUnits').filter(function (o) { return o.orgUnitPath.toLowerCase() === path.toLowerCase(); })[0] || null;
  }

  function under(path, root) { return path === root || root === '/' || path.indexOf(root + '/') === 0; }

  return {
    getDevice: function (serial) {
      if (fakeCheck_(store, SYS, 'getDevice')) return null;
      return view(store.get('gadminDevices', key(serial)));
    },

    listDevices: function (opts) {
      opts = opts || {};
      var empty = fakeCheck_(store, SYS, 'listDevices');
      var list = empty ? [] : store.all('gadminDevices').map(view);
      if (opts.orgUnitPath) {
        var ou = findOrgUnit(opts.orgUnitPath);
        if (!ou) throw err(400, 'Invalid Input: orgUnitPath');
        list = list.filter(function (d) { return opts.includeChildOrgunits ? under(d.orgUnitPath, ou.orgUnitPath) : d.orgUnitPath === ou.orgUnitPath; });
      }
      if (opts.query) {
        var match = fakeDeviceQuery_(opts.query);
        list = list.filter(match);
      }
      return fakePage_('GAdmin', list, {
        pageToken: opts.pageToken, maxResults: opts.maxResults,
        queryKey: [opts.query || '', opts.orgUnitPath || '', !!opts.includeChildOrgunits]
      }, 'chromeosdevices', { dflt: 100, max: 300 });
    },

    patchDevice: function (serial, fields) {
      var timedOut = fakeCheck_(store, SYS, 'patchDevice', true);
      var d = store.get('gadminDevices', key(serial));
      if (!d) throw err(404, 'Resource Not Found: device');
      Object.keys(fields).forEach(function (f) {
        if (!(f in GADMIN_LIMITS_)) throw err(400, 'Invalid Input: ' + f + ' is not writable here');
        if (String(fields[f]).length > GADMIN_LIMITS_[f]) throw err(400, 'Invalid Input: ' + f + ' is longer than ' + GADMIN_LIMITS_[f] + ' characters');
      });
      Object.keys(fields).forEach(function (f) {
        var v = String(fields[f]); // text as given: leading zeros stay
        if (v === '') delete d[f]; else d[f] = v; // the API leaves empty fields out
      });
      store.put('gadminDevices', d.serialNumber, d);
      if (timedOut) throw fakeError_(SYS, timedOut);
      return view(d);
    },

    moveDevices: function (serials, orgUnit) {
      serials = [].concat(serials);
      var ou = findOrgUnit(orgUnit);
      var out = [];
      for (var i = 0; i < serials.length; i += GADMIN_MOVE_BATCH_) {
        var batch = serials.slice(i, i + GADMIN_MOVE_BATCH_);
        var known = [];
        var results = batch.map(function (s) {
          var d = store.get('gadminDevices', key(s));
          if (!d) return { serial: key(s), result: 'refused', reason: 'notFound' };
          known.push(d);
          return { serial: d.serialNumber, result: 'done' };
        });
        var failure = null;
        if (!ou) failure = { thrown: err(400, 'Invalid Input: orgUnitPath') };
        else if (known.length) {
          try { failure = fakeCheck_(store, SYS, 'moveDevices', true); } catch (e) { failure = { thrown: e }; }
        }
        var moved = known;
        if (failure) moved = failure.status === 'timeout' ? known.slice(0, failure.after || 0) : [];
        var changed = {};
        moved.forEach(function (d) {
          d.orgUnitPath = ou.orgUnitPath;
          d.orgUnitId = ou.orgUnitId;
          changed[d.serialNumber] = d;
        });
        store.putMany('gadminDevices', changed);
        if (failure) {
          var e = failure.thrown || fakeError_(SYS, failure);
          // 4xx: Google said no, nothing moved. 5xx or timeout: may have landed, check it.
          var outcome = e.status >= 400 && e.status < 500 ? 'refused' : 'unknown';
          results.forEach(function (r) { if (r.result === 'done') { r.result = outcome; r.reason = e.reason; } });
        }
        out = out.concat(results);
      }
      return out;
    },

    deprovisionDevice: function (serial, reason) {
      var timedOut = fakeCheck_(store, SYS, 'deprovisionDevice', true);
      var d = store.get('gadminDevices', key(serial));
      if (!d) throw err(404, 'Resource Not Found: device');
      if (GADMIN_DEPROVISION_REASONS_.indexOf(reason) < 0) throw err(400, 'Invalid Input: deprovisionReason');
      if (d.status === 'DEPROVISIONED') throw err(400, 'Illegal device state transition.');
      d.status = 'DEPROVISIONED';
      store.put('gadminDevices', d.serialNumber, d);
      if (timedOut) throw fakeError_(SYS, timedOut);
      return view(d);
    },

    getUser: function (email) {
      if (fakeCheck_(store, SYS, 'getUser')) return null;
      var e = String(email || '').trim().toLowerCase();
      var u = store.get('gadminUsers', e);
      if (u) return u;
      return store.all('gadminUsers').filter(function (x) { return (x.aliases || []).indexOf(e) >= 0; })[0] || null;
    },

    listUsers: function (opts) {
      opts = opts || {};
      var empty = fakeCheck_(store, SYS, 'listUsers');
      var list = empty ? [] : store.all('gadminUsers');
      if (opts.query) list = list.filter(fakeUserQuery_(opts.query));
      return fakePage_('GAdmin', list, { pageToken: opts.pageToken, maxResults: opts.maxResults, queryKey: opts.query || '' },
        'users', { dflt: 100, max: 500 });
    },

    listOrgUnits: function (opts) {
      opts = opts || {};
      var empty = fakeCheck_(store, SYS, 'listOrgUnits');
      var root = findOrgUnit(opts.orgUnitPath || '/');
      if (!root) throw err(404, 'Org unit not found');
      var list = empty ? [] : store.all('gadminOrgUnits').filter(function (o) {
        if (opts.type === 'children') return o.parentOrgUnitPath === root.orgUnitPath;
        return o.orgUnitPath !== root.orgUnitPath && under(o.orgUnitPath, root.orgUnitPath);
      });
      return { kind: 'admin#directory#org_units', organizationUnits: list };
    },

    getOrgUnit: function (ref) {
      if (fakeCheck_(store, SYS, 'getOrgUnit')) return null;
      var o = findOrgUnit(ref);
      return o && o.orgUnitPath !== '/' ? o : null;
    },

    insertOrgUnit: function (body) {
      var timedOut = fakeCheck_(store, SYS, 'insertOrgUnit', true);
      body = body || {};
      var name = String(body.name || '').trim();
      if (!name || /\//.test(name)) throw err(400, 'Invalid Input: name');
      var parent = findOrgUnit(body.parentOrgUnitId || body.parentOrgUnitPath || '/');
      if (!parent) throw err(400, 'Invalid Parent Orgunit Id');
      var path = (parent.orgUnitPath === '/' ? '' : parent.orgUnitPath) + '/' + name;
      if (findOrgUnit(path)) throw err(409, 'Invalid Ou Id: org unit already exists');
      var o = {
        kind: 'admin#directory#orgUnit', name: name, description: body.description || undefined,
        orgUnitPath: path, orgUnitId: 'id:03' + ('0000000000' + fakeHash_('ou:' + path)).slice(-12),
        parentOrgUnitPath: parent.orgUnitPath, parentOrgUnitId: parent.orgUnitId, blockInheritance: false
      };
      o = JSON.parse(JSON.stringify(o));
      store.put('gadminOrgUnits', o.orgUnitId, o);
      if (timedOut) throw fakeError_(SYS, timedOut);
      return o;
    }
  };
}

// Recent users, active time and lastSync from the usage truth, as of `today`
// (days before today only). Same rules as fixtures/generate.js, so on the
// fixtures' today the result equals the fixture records.
function fakeApplyUsage_(d, rows, today) {
  var windowStart = fakeAddDays_(today, -GADMIN_ACTIVE_WINDOW_DAYS_);
  var minutes = {};
  var lastIdx = {};
  var order = [];
  var lastDay = '';
  rows.forEach(function (r, i) {
    if (r[0] >= today) return;
    if (r[0] > lastDay) lastDay = r[0];
    if (r[0] >= windowStart) minutes[r[0]] = (minutes[r[0]] || 0) + r[2];
    if (r[1]) { if (!(r[1] in lastIdx)) order.push(r[1]); lastIdx[r[1]] = i; }
  });
  var recent = order.sort(function (a, b) { return lastIdx[b] - lastIdx[a]; }).slice(0, 100).map(function (who) {
    return who === '@unmanaged' ? { type: 'USER_TYPE_UNMANAGED' } : { type: 'USER_TYPE_MANAGED', email: who };
  });
  var days = Object.keys(minutes).sort();
  if (recent.length) d.recentUsers = recent; else delete d.recentUsers;
  if (days.length) d.activeTimeRanges = days.map(function (day) { return { activeTime: minutes[day] * 60000, date: day }; });
  else delete d.activeTimeRanges;
  if (lastDay && lastDay > String(d.lastSync || '').slice(0, 10)) d.lastSync = lastDay + 'T16:00:00.000Z';
  return d;
}

// Query terms: field:value or field:"several words"; several terms must all match.
function fakeQueryTerms_(query) {
  var re = /([A-Za-z_]+)([:=])(?:"([^"]*)"|'([^']*)'|(\S+))|"([^"]*)"|(\S+)/g;
  var terms = [];
  var m;
  while ((m = re.exec(String(query)))) {
    if (m[1]) terms.push({ field: m[1], op: m[2], value: m[3] != null ? m[3] : m[4] != null ? m[4] : m[5] });
    else terms.push({ field: '', op: '', value: m[6] != null ? m[6] : m[7] });
  }
  return terms;
}

// Words as Google's device search sees them: punctuation counts as a space.
function fakeWords_(s) { return String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(String); }

function fakeHasWords_(text, value) {
  var have = fakeWords_(text);
  var want = fakeWords_(value);
  if (!want.length) return true;
  for (var i = 0; i + want.length <= have.length; i++) {
    var ok = true;
    for (var j = 0; j < want.length; j++) if (have[i + j] !== want[j]) { ok = false; break; }
    if (ok) return true;
  }
  return false;
}

function fakeDateIn_(value, range) {
  var day = String(value || '').slice(0, 10);
  if (!day) return false;
  var m = /^(\d{4}-\d{2}-\d{2})?(\.\.)?(\d{4}-\d{2}-\d{2})?$/.exec(range);
  if (!m) throw Services.error('GAdmin', 400, 'invalid', 'Invalid query: date range');
  if (!m[2]) return day === m[1];
  return (!m[1] || day >= m[1]) && (!m[3] || day <= m[3]);
}

// chromeosdevices.list query operators (Directory API "list query operators").
function fakeDeviceQuery_(query) {
  var STATUS = { provisioned: ['ACTIVE'], disabled: ['DISABLED'], deprovisioned: ['DEPROVISIONED'], managed: ['ACTIVE', 'DISABLED'] };
  var tests = fakeQueryTerms_(query).map(function (t) {
    var v = String(t.value || '');
    var lv = v.toLowerCase();
    switch (t.field.toLowerCase()) {
      case 'status':
        if (!STATUS[lv]) throw Services.error('GAdmin', 400, 'invalid', 'Invalid query: status');
        return function (d) { return STATUS[lv].indexOf(d.status) >= 0; };
      case 'id':
        if (v.length < 3) throw Services.error('GAdmin', 400, 'invalid', 'Invalid query: id needs 3 characters');
        return function (d) { return d.serialNumber.toLowerCase().indexOf(lv) >= 0; };
      case 'asset_id': return function (d) { return String(d.annotatedAssetId || '').toLowerCase().indexOf(lv) >= 0; };
      case 'user': return function (d) { return fakeHasWords_(d.annotatedUser, v); };
      case 'location': return function (d) { return fakeHasWords_(d.annotatedLocation, v); };
      case 'note': return function (d) { return fakeHasWords_(d.notes, v); };
      case 'public_model_name': return function (d) { return String(d.model || '').toLowerCase().indexOf(lv) >= 0; };
      case 'recent_user':
        return function (d) { return (d.recentUsers || []).some(function (u) { return String(u.email || '').toLowerCase() === lv; }); };
      case 'wifi_mac': return function (d) { return String(d.macAddress || '') === lv.replace(/[:\-]/g, ''); };
      case 'ethernet_mac': return function (d) { return String(d.ethernetMacAddress || '') === lv.replace(/[:\-]/g, ''); };
      case 'sync': return function (d) { return fakeDateIn_(d.lastSync, v); };
      case 'register': return function (d) { return fakeDateIn_(d.lastEnrollmentTime, v); };
      case 'aue': return function (d) { return fakeDateIn_(d.autoUpdateThrough, v); };
      case '':
        // Free text (assumed): any of serial, Asset ID, model, or a word of the annotated fields.
        return function (d) {
          return d.serialNumber.toLowerCase().indexOf(lv) >= 0 || String(d.annotatedAssetId || '').toLowerCase().indexOf(lv) >= 0 ||
            String(d.model || '').toLowerCase().indexOf(lv) >= 0 ||
            fakeHasWords_([d.annotatedUser, d.annotatedLocation, d.notes].join(' '), v);
        };
      default:
        throw Services.error('GAdmin', 400, 'invalid', 'Invalid query: unknown field ' + t.field);
    }
  });
  return function (d) { return tests.every(function (t) { return t(d); }); };
}

// users.list query (Directory API "search for users"): field:value matches a
// whole value, field:value* a prefix; field=value is exact.
function fakeUserQuery_(query) {
  function textTest(get, t) {
    var v = String(t.value).toLowerCase();
    var prefix = t.op === ':' && /\*$/.test(v);
    if (prefix) v = v.slice(0, -1);
    return function (u) {
      return [].concat(get(u)).some(function (x) {
        x = String(x || '').toLowerCase();
        return prefix ? x.indexOf(v) === 0 : x === v;
      });
    };
  }
  var tests = fakeQueryTerms_(query).map(function (t) {
    switch (t.field) {
      case 'email': return textTest(function (u) { return [u.primaryEmail].concat(u.aliases || []); }, t);
      case 'givenName': return textTest(function (u) { return u.name.givenName; }, t);
      case 'familyName': return textTest(function (u) { return u.name.familyName; }, t);
      case 'isSuspended': return function (u) { return String(!!u.suspended) === String(t.value).toLowerCase(); };
      case 'orgUnitPath':
        return function (u) { var p = String(t.value); return u.orgUnitPath === p || u.orgUnitPath.indexOf(p.replace(/\/$/, '') + '/') === 0; };
      case '':
        return function (u) {
          var v = String(t.value).toLowerCase();
          return [u.primaryEmail, u.name.givenName, u.name.familyName].some(function (x) { return String(x).toLowerCase().indexOf(v) === 0; });
        };
      default:
        throw Services.error('GAdmin', 400, 'invalid', 'Invalid query: unknown field ' + t.field);
    }
  });
  return function (u) { return tests.every(function (t) { return t(u); }); };
}
