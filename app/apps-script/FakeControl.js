// FakeControl: how tests, the preview and a tester in the test copy steer the
// fakes. Everything here lives in the FakeStore's control collection, so it
// holds across calls (and across executions in the fake-data Sheet).
//
//   FakeControl.fail({ system, method, status, reason, times, skip, after, retryAfter })
//     system  gadmin | pdq | meraki | iiqUsers      method  a method name or '*'
//     status  403 | 429 | 5xx | 'timeout' | 'empty' (an empty list with 200)
//     times   how many calls fail (default 1)       skip    calls to let through first
//     after   moveDevices: devices moved in the failing 50-device call before it
//             fails (timeouts only; the whole call answers "unknown")
//   FakeControl.clearFailures()
//   FakeControl.today()              the fakes' "today" (YYYY-MM-DD), 2026-12-09 at first
//   FakeControl.playDays(n, opts)    moves today forward n days; each device signs in as
//                                    it did a week earlier, unless opts.repeat === false
//   FakeControl.addSession(serial, date, email|null, minutes)   one more usage-truth row
//   FakeControl.setOption(name, value) / option(name)
//     merakiOmitDeviceNames: clients/search leaves out recentDeviceName and
//     recentDeviceSerial (not in its documented schema; T03)
//   FakeControl.reset()              back to the fixtures (memory store only)

var FAKE_TODAY_ = '2026-12-09'; // the fixtures' today (fixtures/README.md)

var FAKE_SYSTEM_NAMES_ = { gadmin: 'GAdmin', pdq: 'PDQ', meraki: 'Meraki', iiqUsers: 'IIQ users' };

var FakeControl = {
  today: function () {
    return fakeData_().get('control', 'today') || FAKE_TODAY_;
  },

  fail: function (rule) {
    if (!FAKE_SYSTEM_NAMES_[rule.system]) throw new Error('FakeControl.fail: unknown system ' + rule.system);
    var s = rule.status;
    if (!(s === 'timeout' || s === 'empty' || (typeof s === 'number' && s >= 400 && s < 600))) {
      throw new Error('FakeControl.fail: status must be 4xx, 5xx, timeout or empty');
    }
    var store = fakeData_();
    var list = store.get('control', 'failures') || [];
    list.push({
      system: rule.system, method: rule.method || '*', status: s, reason: rule.reason || '',
      times: rule.times || 1, skip: rule.skip || 0, after: rule.after || 0, retryAfter: rule.retryAfter || 0
    });
    store.put('control', 'failures', list);
  },

  failures: function () { return fakeData_().get('control', 'failures') || []; },

  clearFailures: function () { fakeData_().put('control', 'failures', []); },

  option: function (name) {
    var o = fakeData_().get('control', 'options') || {};
    return o[name];
  },

  setOption: function (name, value) {
    var store = fakeData_();
    var o = store.get('control', 'options') || {};
    o[name] = value;
    store.put('control', 'options', o);
  },

  addSession: function (serial, date, email, minutes) {
    var store = fakeData_();
    var rows = store.get('usageTruth', serial) || [];
    rows.push([date, email, Number(minutes) || 0]);
    store.put('usageTruth', serial, fakeSortRows_(rows));
  },

  playDays: function (n, opts) {
    opts = opts || {};
    var store = fakeData_();
    var start = FakeControl.today();
    var end = fakeAddDays_(start, n);
    if (opts.repeat !== false) {
      var status = {};
      var macOf = {};
      store.all('gadminDevices').forEach(function (d) { status[d.serialNumber] = d.status; if (d.macAddress) macOf[d.serialNumber] = fakeMac_(d.macAddress); });
      var changed = {};
      store.keys('usageTruth').forEach(function (serial) {
        if (status[serial] && status[serial] !== 'ACTIVE') return; // disabled or deprovisioned: no use
        var rows = store.get('usageTruth', serial);
        var add = [];
        for (var day = start; day < end; day = fakeAddDays_(day, 1)) {
          var weekAgo = fakeAddDays_(day, -7);
          rows.concat(add).forEach(function (r) { if (r[0] === weekAgo) add.push([day, r[1], r[2]]); });
        }
        if (add.length) changed[serial] = fakeSortRows_(rows.concat(add));
      });
      store.putMany('usageTruth', changed);
      // A device used at school is seen by Meraki that day.
      var seen = {};
      Object.keys(changed).forEach(function (serial) {
        var c = macOf[serial] && store.get('merakiClients', macOf[serial]);
        if (!c || !c.records || !c.records.length) return;
        var rows = changed[serial], t = Date.parse(rows[rows.length - 1][0] + 'T15:00:00Z') / 1000;
        var newest = c.records.reduce(function (a, r) { return Number(r.lastSeen) > Number(a.lastSeen) ? r : a; });
        if (t > Number(newest.lastSeen)) { newest.lastSeen = t; seen[macOf[serial]] = c; }
      });
      store.putMany('merakiClients', seen);
    }
    store.put('control', 'today', end);
    return end;
  },

  reset: function () { FakeStore.reset(); }
};

function fakeAddDays_(date, n) {
  var t = new Date(date + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

// Stable sort by date, keeping the order of a day's sessions.
function fakeSortRows_(rows) {
  return rows.map(function (r, i) { return [r, i]; })
    .sort(function (a, b) { return a[0][0] < b[0][0] ? -1 : a[0][0] > b[0][0] ? 1 : a[1] - b[1]; })
    .map(function (x) { return x[0]; });
}

// Called at the start of every fake method (and once per 50-device call in a
// move). Consumes a matching failure rule. HTTP failures throw here; so does a
// timeout on a read. A timeout on a write and an empty-200 come back for the
// method to act out (a write that timed out may still have landed).
function fakeCheck_(store, system, method, isWrite) {
  var list = store.get('control', 'failures') || [];
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (r.system !== system || (r.method !== '*' && r.method !== method)) continue;
    if (r.skip > 0) { r.skip -= 1; store.put('control', 'failures', list); return null; }
    r.times -= 1;
    if (r.times <= 0) list.splice(i, 1);
    store.put('control', 'failures', list);
    if (r.status === 'empty' || (r.status === 'timeout' && isWrite)) return r;
    throw fakeError_(system, r);
  }
  return null;
}

var FAKE_DEFAULT_REASONS_ = {
  // Directory API reasons (Google answers some rate limits with 403).
  gadmin: { 400: 'invalid', 403: 'userRateLimitExceeded', 404: 'notFound', 409: 'duplicate', 429: 'rateLimitExceeded', 500: 'backendError', 503: 'backendError' },
  other: { 400: 'badRequest', 401: 'unauthorized', 403: 'forbidden', 404: 'notFound', 429: 'rateLimited', 500: 'serverError', 502: 'badGateway', 503: 'serviceUnavailable' }
};

function fakeError_(system, rule) {
  var name = FAKE_SYSTEM_NAMES_[system];
  if (rule.status === 'timeout') return Services.error(name, 0, 'timeout', 'no answer in time', { timeout: true });
  var reasons = FAKE_DEFAULT_REASONS_[system === 'gadmin' ? 'gadmin' : 'other'];
  var reason = rule.reason || reasons[rule.status] || (rule.status >= 500 ? 'backendError' : 'error');
  var message = /ratelimit|quota/i.test(reason) ? 'Rate limit exceeded' : rule.status >= 500 ? 'Backend error' : 'Request refused';
  var extra = rule.status === 429 ? { retryAfter: rule.retryAfter || 1 } : null;
  return Services.error(name, rule.status, reason, message, extra);
}
