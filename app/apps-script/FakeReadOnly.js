// Fakes of the read-only systems over the FakeStore (T11): PDQ (Connect legacy
// v1 device records), Meraki (Dashboard API v1) and IIQ users (Incident IQ v1
// user records). Each obeys FakeControl failure rules.

function makeFakePdq_(store) {
  var SYS = 'pdq';
  return {
    // The serial exactly as given: PDQ's string filters "match exactly", so a serial PDQ holds in mixed case (a VM's "VMware-56 4d …")
    // is not found by its upper-case form. (The real layer sends the serial as it was given.)
    getDevice: function (serial) {
      if (fakeCheck_(store, SYS, 'getDevice')) return null;
      var s = String(serial == null ? '' : serial).trim();
      return store.get('pdqDevices', s) || store.all('pdqDevices').filter(function (x) { return String(x.serialNumber) === s; })[0] || null;
    },
    // Page size up to 100 (assumed from PDQ's newer API; legacy v1 paging is not recorded).
    listDevices: function (opts) {
      opts = opts || {};
      var list = fakeShrink_(fakeCheck_(store, SYS, 'listDevices'), store.all('pdqDevices'));
      return fakePage_('PDQ', list, { pageToken: opts.pageToken, maxResults: opts.maxResults }, 'data', { dflt: 100, max: 100 });
    }
  };
}

function fakeMac_(mac) {
  var hex = String(mac == null ? '' : mac).toLowerCase().replace(/[^0-9a-f]/g, '');
  return hex.length === 12 ? hex.match(/../g).join(':') : String(mac == null ? '' : mac).trim().toLowerCase();
}

function makeFakeMeraki_(store) {
  var SYS = 'meraki';
  return {
    // GET /organizations/{orgId}/clients/search?mac= : one record per network
    // the client was seen on (the caller keeps the newest lastSeen). A MAC
    // Meraki has never seen is a 404, which the interface returns as null.
    searchClient: function (mac) {
      var empty;
      // A 404 is what the real layer answers "not seen" for (a wrong organization or key is a 404 too: see Copies.merakiReady).
      try { empty = fakeCheck_(store, SYS, 'searchClient'); } catch (e) { if (e.status === 404) return null; throw e; }
      var c = store.get('merakiClients', fakeMac_(mac));
      if (!c) return null;
      if (empty) c.records = [];
      // The documented answer has recentDeviceMac but neither recentDeviceName nor recentDeviceSerial: the access point's name is
      // GET /organizations/{id}/devices?macs[]=. The fixtures keep the names (another tool reads the field, so it may be there);
      // the option merakiOmitDeviceNames gives the documented answer, and the tests of the lookup set it.
      if (FakeControl.option('merakiOmitDeviceNames')) {
        c.records.forEach(function (r) { delete r.recentDeviceName; delete r.recentDeviceSerial; });
      }
      return c;
    },

    // GET /organizations/{orgId}/devices?macs[]= : exact MAC match, unknown
    // MACs are simply absent. The access points and switches are the ones
    // the client records name (generated here, not a fixture file).
    // GET /organizations/{orgId}/networks
    listNetworks: function () {
      var rule = fakeCheck_(store, SYS, 'listNetworks');
      var seen = {}, out = [];
      store.all('merakiClients').forEach(function (c) {
        c.records.forEach(function (r) {
          if (r.network && !seen[r.network.id]) { seen[r.network.id] = true; out.push({ id: r.network.id, name: r.network.name }); }
        });
      });
      return fakeShrink_(rule, out);
    },

    // GET /networks/{networkId}/clients?timespan=604800 : the clients seen on
    // one network in the last 7 days (lastSeen in epoch seconds), from the
    // fixtures' clients. Nothing in the app reads it now: the T31 check for
    // clients nobody claims is gone (ADR-0005 rule 53, T63).
    listNetworkClients: function (networkId) {
      var rule = fakeCheck_(store, SYS, 'listNetworkClients');
      var out = [];
      store.all('merakiClients').forEach(function (c) {
        c.records.forEach(function (r) {
          if (!r.network || r.network.id !== networkId) return;
          out.push({ id: c.clientId, mac: c.mac, description: r.description, ip: r.ip, manufacturer: c.manufacturer, os: r.os,
            recentDeviceName: r.recentDeviceName, ssid: r.ssid, switchport: r.switchport, status: r.status, firstSeen: r.firstSeen, lastSeen: r.lastSeen });
        });
      });
      return fakeShrink_(rule, out);
    },

    getDevicesByMac: function (macs) {
      var want = {};
      [].concat(macs).forEach(function (m) { want[fakeMac_(m)] = true; });
      var rule = fakeCheck_(store, SYS, 'getDevicesByMac');
      var seen = {};
      var out = [];
      store.all('merakiClients').forEach(function (c) {
        c.records.forEach(function (r) {
          var m = r.recentDeviceMac;
          if (!m || !want[m] || seen[m]) return;
          seen[m] = true;
          var isSwitch = /-SW-/.test(r.recentDeviceName || '');
          out.push({
            name: r.recentDeviceName || '', serial: r.recentDeviceSerial || '', mac: m,
            networkId: r.network.id, productType: isSwitch ? 'switch' : 'wireless', model: isSwitch ? 'MS225-48LP' : 'MR46',
            lanIp: null, firmware: isSwitch ? 'switch-17-1-4' : 'wireless-31-1-6', tags: [], notes: '', address: '', lat: 41.43, lng: -71.46
          });
        });
      });
      return fakeShrink_(rule, out);
    }
  };
}

// What IIQ's light list (POST /users/list) holds of a user: an IIQ employee's sample shows these twelve and no Grade, IsActive or IsDeleted.
var FAKE_IIQ_LIGHT_ = ['UserId', 'SiteId', 'Name', 'FirstName', 'LastName', 'Email', 'Username', 'SchoolIdNumber', 'LocationId', 'LocationName', 'RoleId', 'RoleName'];
// What the real layer keeps of the full record (POST /users): the fields the tool uses.
var FAKE_IIQ_RECORD_ = ['UserId', 'Email', 'FirstName', 'LastName', 'SchoolIdNumber', 'LocationName', 'RoleName', 'Grade', 'IsActive', 'IsDeleted'];

function makeFakeIiqUsers_(store) {
  var SYS = 'iiqUsers';
  function only(list, fields) {
    return list.map(function (u) { var o = {}; fields.forEach(function (k) { if (k in u) o[k] = u[k]; }); return o; });
  }
  return {
    getUser: function (email) {
      if (fakeCheck_(store, SYS, 'getUser')) return null;
      var e = String(email || '').trim().toLowerCase();
      return store.get('iiqUsers', e) ||
        store.all('iiqUsers').filter(function (u) { return String(u.Email).toLowerCase() === e; })[0] || null;
    },
    // IIQ pages with $p / $s and answers Items + Paging; the interface keeps the common { users, nextPageToken } envelope. Up to 1000 a
    // page (assumed). The light list: no Grade, IsActive or IsDeleted, as in the sample an IIQ employee posted.
    listUsers: function (opts) {
      opts = opts || {};
      var list = fakeShrink_(fakeCheck_(store, SYS, 'listUsers'), store.all('iiqUsers'));
      return fakePage_('IIQ users', only(list, FAKE_IIQ_LIGHT_), { pageToken: opts.pageToken, maxResults: opts.maxResults }, 'users', { dflt: 100, max: 1000 });
    },
    // The full record, cut to the fields the tool uses (the real layer does the same).
    listUserRecords: function (opts) {
      opts = opts || {};
      var list = fakeShrink_(fakeCheck_(store, SYS, 'listUserRecords'), store.all('iiqUsers'));
      return fakePage_('IIQ users', only(list, FAKE_IIQ_RECORD_), { pageToken: opts.pageToken, maxResults: opts.maxResults }, 'users', { dflt: 100, max: 1000 });
    }
  };
}
