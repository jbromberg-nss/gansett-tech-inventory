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
//   patchDevice(serial, fields, deviceId?) -> chromeosdevice   fields: annotatedUser (100),
//                                             annotatedLocation (200), annotatedAssetId (200),
//                                             notes (500); "" clears a field
//   moveDevices(serials, orgUnit, ids?)    -> [{ serial, result: 'done'|'refused'|'unknown', reason? }]
//                                             orgUnit is a path or an "id:..." OU ID; sent to
//                                             Google 50 devices per call
//   deprovisionDevice(serial, reason,      -> chromeosdevice   reason: retiring_device,
//     deviceId?)                              same_model_replacement, different_model_replacement,
//                                             upgrade_transfer
//   patchDevices(items)                    -> [{ serial, result: 'done'|'refused'|'unknown'|'skipped', status?, reason?, call? }]
//                                             items: [{ serial, fields, deviceId? }], the same fields as patchDevice. Never throws for one
//                                             device's failure: the answer says (4xx refused, 5xx or timeout unknown; `status` is the HTTP code,
//                                             which the queue reads to tell an outage from one device's own trouble). The real layer sends
//                                             them through UrlFetchApp.fetchAll in chunks (GADMIN_PATCH_CHUNK, a Script Property, start 20),
//                                             and waits 1, 2, 4, 8, 16 s plus up to 1 s on 429 (and 403 rate limits), shrinking the chunk; a 5xx is
//                                             sent again twice with the same waits first (patchDevice and deprovisionDevice do the same).
//                                             `call`: answers that share one failed call (a whole chunk or batch that threw, or that Google
//                                             refused or timed out as a whole) carry the same tag, so a caller can count one failed call once
//                                             (moveDevices and deprovisionDevices tag theirs the same way). `items.stillWanted(serials)`, a
//                                             function set on the items array, is asked before each chunk goes out and answers { serial: true }
//                                             for the ones still wanted; the rest are answered 'skipped' and nothing is sent for them.
//   getDevices(items)                      -> [{ serial, result: 'done', device } | { serial, result: 'unknown', status?, reason?, call? }]
//                                             items: [{ serial, deviceId? }]. Google Admin's own record of each device (null when it has
//                                             none), read now: by the ID given (UrlFetchApp.fetchAll, 20 at a time, the waits of the writes) or
//                                             searched by serial when none is. Never throws for one device. The write queue reads with this
//                                             before it writes, so it works from what Google Admin holds at that moment, not from last night.
//   deprovisionDevices(items, reason)      -> [{ serial, result: 'done'|'refused'|'unknown', reason? }]
//                                             items: [{ serial, deviceId? }]; one batchChangeStatus call (at most 50 devices) per 50 items,
//                                             each device's own error read from the answer
//   The device ID getDevice returned may be passed to the three writes (moveDevices takes { serial: deviceId }):
//   the real layer then skips its own search for the device (one HTTP call for a write, not two or three).
//   Without it each write finds the device itself, as before. An ID that is not the device's is a 404.
//   getUser(email)                         -> user | null      (a primary email or an alias)
//   listUsers({pageToken, maxResults,      -> { users: [...], nextPageToken? }   up to 500
//     query})                                 query: email:, givenName:, familyName:,
//                                             isSuspended=, orgUnitPath=
//   listOrgUnits({orgUnitPath, type})      -> { organizationUnits: [...] }   type: all|children
//   getOrgUnit(pathOrId)                   -> orgUnit | null
//   (There is no insertOrgUnit: the tool never creates OUs, asks for no OU Create and only the read-only OU scope.)
// PDQ (PDQ Connect legacy v1 shapes, read-only)
//   getDevice(serial)                      -> device | null   (filter[serialNumber] is exact: the serial goes as given)
//   listDevices({pageToken, maxResults})   -> { data: [...], nextPageToken? }   up to 100
// Meraki (Dashboard API v1, read-only)
//   searchClient(mac)                      -> clients/search response | null (404: not seen). Documents recentDeviceMac and
//                                             recentDeviceName/Serial as the access point; the name is not always there, so a name
//                                             comes from getDevicesByMac. A wrong organization or key is a 404 too: ask listNetworks first.
//   getDevicesByMac(macs)                  -> [organization device]  (devices?macs[]=, exact; the real layer sends at most 40 a call)
//   listNetworks()                         -> [network]   the organization's networks; a wrong organization ID or key is a 404 here
//                                             (Copies.merakiReady and Test connections turn that into words, and an empty list is an error)
//   listNetworkClients(networkId)          -> [client]   one network's clients of the last 7 days, one page of up to 5000
// Dell (warranty API v5 asset entitlements, read-only; T36)
//   getWarranties(tags)                    -> [{ serviceTag, invalid, shipDate, entitlements: [{ startDate,
//                                             endDate, serviceLevelDescription, entitlementType }] }]   100 a call
// Mail (T79, rule 72: the only email the tool sends)
//   send({ to: [addresses], subject, body })  -> true     the real layer is MailApp.sendEmail; the fake keeps every message
//                                             (FakeControl.mail()). A body never holds a student's or a staff member's name.
// IIQ users (Incident IQ v1 user records, read-only: student number or staff ID, grade, school)
//   getUser(email)                         -> user record | null
//   listUsers({pageToken, maxResults})     -> { users: [...], nextPageToken? }   up to 1000. IIQ's light list (POST /users/list): UserId, Email,
//                                             names, SchoolIdNumber, LocationName, RoleName and no Grade, IsActive or IsDeleted
//   listUserRecords({pageToken, maxResults}) -> { users: [...], nextPageToken? }  up to 1000. The full record (POST /users), cut to the
//                                             fields the tool uses: those and Grade, IsActive and IsDeleted. The people copy reads this one.
// Drive (the tool account's own Drive: imports and exports, ADR-0005 rules 77 and 78; T80)
//   readTable(fileId)                      -> { name, kind: 'sheet'|'xlsx', tab, tabs, rows: [[text]], trashFailed? }
//                                             the first tab of a Google Sheet, or of an Excel (.xlsx) file, as text exactly as a
//                                             person sees it. An .xlsx is read through a one-time conversion copy that is trashed
//                                             after reading; no file is ever edited or moved. Any other file is a 415.
//   shareFile(fileId, emails)              -> { shared: [email], failed: [{email, status, reason}] }   each address may open the file or
//                                             folder (viewer), no email sent; an address Drive refuses is in failed and does not stop the rest
//   unshareFile(fileId, emails)            -> { removed: [email], failed: n }   takes that read access away again (Remove technician)

var Services = {
  INTERFACES: {
    gadmin: ['getDevice', 'getDevices', 'listDevices', 'patchDevice', 'moveDevices', 'deprovisionDevice', 'patchDevices', 'deprovisionDevices',
      'getUser', 'listUsers', 'listOrgUnits', 'getOrgUnit'],
    pdq: ['getDevice', 'listDevices'],
    meraki: ['searchClient', 'getDevicesByMac', 'listNetworks', 'listNetworkClients'],
    iiqUsers: ['getUser', 'listUsers', 'listUserRecords'],
    dell: ['getWarranties'],
    drive: ['readTable', 'shareFile', 'unshareFile'],
    mail: ['send']
  },

  _made: {},

  get: function (system) {
    var mode = Settings.servicesMode();
    var key = mode + ':' + system;
    if (!Services._made[key]) {
      // The real copy is pushed without the Fake*.js files (.claspignore): on it, SERVICES not set to "real" stops here, plainly.
      if (mode !== 'real' && typeof FakeStore === 'undefined') throw Debug.userError('This copy has no fake data, so its SERVICES setting must be "real". Ask the owner to set the Script Property.');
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
  drive: function () { return Services.get('drive'); },
  mail: function () { return Services.get('mail'); },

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
      if (Core.isFixtureSerial(s)) throw new Error(system + ' (real) refuses a test serial.');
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
  dell: function () { return makeFakeDell_(fakeData_()); },
  drive: function () { return makeFakeDrive_(fakeData_()); },
  mail: function () { return makeFakeMail_(fakeData_()); }
};
