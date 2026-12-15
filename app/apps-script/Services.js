// Services: one interface per outside system (ADR-0003), each with a real and a
// fake implementation. The SERVICES setting picks which (Settings.servicesMode).
// Code elsewhere calls Services.gadmin(), .pdq(), .meraki(), .iiqUsers() and
// never knows which one it got.
//
// The interfaces (domain terms; serials in, API-shaped records out). A list
// call answers { <the API's list key>: [...], nextPageToken? }; the token is
// opaque and only good for the same query. Errors are Services.error(...):
// err.system, err.status (HTTP code, 0 for a timeout), err.reason.
//
// GAdmin (Directory API shapes)
//   getDevice(serial)                      -> chromeosdevice | null
//   listDevices({pageToken, maxResults,    -> { chromeosdevices: [...], nextPageToken? }
//     query, orgUnitPath,                     maxResults up to 300 (default 100); query uses
//     includeChildOrgunits})                  Google's operators (id:, asset_id:, user:, ...)
//   patchDevice(serial, fields)            -> chromeosdevice   fields: annotatedUser (100),
//                                             annotatedLocation (200), annotatedAssetId (200),
//                                             notes (500); "" clears a field
//   moveDevices(serials, orgUnit)          -> [{ serial, result: 'done'|'refused'|'unknown', reason? }]
//                                             orgUnit is a path or an "id:..." OU ID; sent to
//                                             Google 50 devices per call
//   deprovisionDevice(serial, reason)      -> chromeosdevice   reason: retiring_device,
//                                             same_model_replacement, different_model_replacement,
//                                             upgrade_transfer
//   getUser(email)                         -> user | null      (a primary email or an alias)
//   listUsers({pageToken, maxResults,      -> { users: [...], nextPageToken? }   up to 500
//     query})                                 query: email:, givenName:, familyName:,
//                                             isSuspended=, orgUnitPath=
//   listOrgUnits({orgUnitPath, type})      -> { organizationUnits: [...] }   type: all|children
//   getOrgUnit(pathOrId)                   -> orgUnit | null
//   insertOrgUnit({name, parentOrgUnitPath -> orgUnit
//     | parentOrgUnitId, description})
// PDQ (PDQ Connect legacy v1 shapes, read-only)
//   getDevice(serial)                      -> device | null
//   listDevices({pageToken, maxResults})   -> { data: [...], nextPageToken? }   up to 100
// Meraki (Dashboard API v1, read-only)
//   searchClient(mac)                      -> clients/search response | null (404: not seen)
//   getDevicesByMac(macs)                  -> [organization device]  (devices?macs[]=, exact)
// Dell (warranty API v5 asset entitlements, read-only; T36)
//   getWarranties(tags)                    -> [{ serviceTag, invalid, shipDate, entitlements: [{ startDate,
//                                             endDate, serviceLevelDescription, entitlementType }] }]   100 a call
// IIQ users (Incident IQ v1 user records, read-only: student number or staff ID, grade, school)
//   getUser(email)                         -> user record | null
//   listUsers({pageToken, maxResults})     -> { users: [...], nextPageToken? }   up to 1000

var Services = {
  INTERFACES: {
    gadmin: ['getDevice', 'listDevices', 'patchDevice', 'moveDevices', 'deprovisionDevice',
      'getUser', 'listUsers', 'listOrgUnits', 'getOrgUnit', 'insertOrgUnit'],
    pdq: ['getDevice', 'listDevices'],
    meraki: ['searchClient', 'getDevicesByMac', 'listNetworks', 'listNetworkClients'],
    iiqUsers: ['getUser', 'listUsers'],
    dell: ['getWarranties']
  },

  _made: {},

  get: function (system) {
    var mode = Settings.servicesMode();
    var key = mode + ':' + system;
    if (!Services._made[key]) {
      var maker = (mode === 'real' ? RealServices : FakeServices)[system];
      Services._made[key] = maker();
    }
    return Services._made[key];
  },

  gadmin: function () { return Services.get('gadmin'); },
  pdq: function () { return Services.get('pdq'); },
  meraki: function () { return Services.get('meraki'); },
  iiqUsers: function () { return Services.get('iiqUsers'); },
  dell: function () { return Services.get('dell'); },

  // Forget made instances (tests switch settings between cases).
  reset: function () { Services._made = {}; },

  // One error shape for real and fake layers: callers read status and reason
  // (Google answers some rate limits with 403, so the reason decides).
  // Messages never carry an email or a name.
  error: function (system, status, reason, message, extra) {
    var e = new Error(system + ' ' + (status ? status : 'timeout') + (reason ? ' ' + reason : '') + ': ' + message);
    e.system = system;
    e.status = status;
    e.reason = reason || '';
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  },

  // The real layers call this on every serial they are given, before anything
  // else: fixture data must never reach real GAdmin or PDQ (ADR-0003).
  refuseFixtureSerials: function (system, serials) {
    [].concat(serials).forEach(function (s) {
      if (Core.isFixtureSerial(s)) throw new Error(system + ' (real) refuses test serial ' + String(s).trim().toUpperCase() + '.');
    });
  }
};

// Paging shared by the fakes. Like Google's, the token is opaque and tied to
// the query it came from: a token from another query is a 400.
function fakePage_(system, list, opts, listKey, limits) {
  opts = opts || {};
  limits = limits || { dflt: 100, max: 300 };
  var size = Math.max(1, Math.min(Number(opts.maxResults) || limits.dflt, limits.max));
  var tag = fakeHash_(listKey + '|' + JSON.stringify(opts.queryKey || ''));
  var start = 0;
  if (opts.pageToken) {
    var m = /^p([0-9a-z]+)\.([0-9a-z]+)$/.exec(String(opts.pageToken));
    if (!m || m[2] !== tag) throw Services.error(system, 400, 'invalid', 'Invalid pageToken');
    start = parseInt(m[1], 36);
  }
  var out = {};
  out[listKey] = JSON.parse(JSON.stringify(list.slice(start, start + size)));
  if (start + size < list.length) out.nextPageToken = 'p' + (start + size).toString(36) + '.' + tag;
  return out;
}

function fakeHash_(s) {
  var h = 2166136261;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return (h >>> 0).toString(36);
}

// Fake data: the FakeStore over the fixtures. Under node (tests, preview) the
// harness puts the fixtures in a global FIXTURES and the store keeps them in
// memory. In the test copy in Google, the FAKE_DATA_SHEET_ID setting names a
// separate fake-data Sheet that holds the same records and their changes.
function fakeData_() {
  return FakeStore.open();
}

var FakeServices = {
  gadmin: function () { return makeFakeGAdmin_(fakeData_()); },
  pdq: function () { return makeFakePdq_(fakeData_()); },
  meraki: function () { return makeFakeMeraki_(fakeData_()); },
  iiqUsers: function () { return makeFakeIiqUsers_(fakeData_()); },
  dell: function () { return makeFakeDell_(fakeData_()); }
};
