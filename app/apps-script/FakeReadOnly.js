// Fakes of the read-only systems over the FakeStore (T11): PDQ (Connect legacy
// v1 device records), Meraki (Dashboard API v1) and IIQ users (Incident IQ v1
// user records). Each obeys FakeControl failure rules.

function makeFakePdq_(store) {
  var SYS = 'pdq';
  return {
    // Exact serial first, then any case (PDQ serials include odd ones such as
    // a VM's "VMware-56 4d …" text, so no upper-casing of the key).
    getDevice: function (serial) {
      if (fakeCheck_(store, SYS, 'getDevice')) return null;
      var s = String(serial == null ? '' : serial).trim();
      var d = store.get('pdqDevices', s);
      if (d) return d;
      var lower = s.toLowerCase();
      return store.all('pdqDevices').filter(function (x) { return String(x.serialNumber).toLowerCase() === lower; })[0] || null;
    },
    // Page size up to 100 (assumed from PDQ's newer API; legacy v1 paging is not recorded).
    listDevices: function (opts) {
      opts = opts || {};
      var list = fakeCheck_(store, SYS, 'listDevices') ? [] : store.all('pdqDevices');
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
      var empty = fakeCheck_(store, SYS, 'searchClient');
      var c = store.get('merakiClients', fakeMac_(mac));
      if (!c) return null;
      if (empty) c.records = [];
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
      if (fakeCheck_(store, SYS, 'listNetworks')) return [];
      var seen = {}, out = [];
      store.all('merakiClients').forEach(function (c) {
        c.records.forEach(function (r) {
          if (r.network && !seen[r.network.id]) { seen[r.network.id] = true; out.push({ id: r.network.id, name: r.network.name }); }
        });
      });
      return out;
    },

    // GET /networks/{networkId}/clients?timespan=604800 : the clients seen on
    // one network in the last 7 days (lastSeen in epoch seconds). Besides the
    // fixtures' clients, each school network has four the record does not know,
    // made up here (T31): an HP printer on a switch port and a Promethean panel
    // (both should be flagged), an iPhone with a private Wi-Fi address and a
    // laptop on the guest SSID (both should be left out).
    listNetworkClients: function (networkId) {
      if (fakeCheck_(store, SYS, 'listNetworkClients')) return [];
      var out = [], name = '';
      store.all('merakiClients').forEach(function (c) {
        c.records.forEach(function (r) {
          if (!r.network || r.network.id !== networkId) return;
          name = r.network.name;
          out.push({ id: c.clientId, mac: c.mac, description: r.description, ip: r.ip, manufacturer: c.manufacturer, os: r.os,
            recentDeviceName: r.recentDeviceName, ssid: r.ssid, switchport: r.switchport, status: r.status, firstSeen: r.firstSeen, lastSeen: r.lastSeen });
        });
      });
      var i = ['NPS', 'NHS', 'NES', 'CO'].indexOf(name);
      if (i < 0) return out;
      var day = Date.parse(FakeControl.today() + 'T14:00:00Z') / 1000;
      var n = '0' + (i + 1);
      function extra(id, mac, manufacturer, description, os, ssid, port) {
        out.push({ id: id + n, mac: mac, description: description, ip: '10.' + (20 + i) + '.99.' + (10 + out.length % 200), manufacturer: manufacturer, os: os,
          recentDeviceName: name + (port ? '-SW-01' : '-AP-101'), ssid: ssid, switchport: port, status: 'Online', firstSeen: day - 60 * 86400, lastSeen: day });
      }
      extra('kprn', 'a0:d3:c1:00:' + n + ':01', 'Hewlett Packard', name + '-LIB-PRINTER', null, null, '14');
      extra('kpan', '00:1b:4f:00:' + n + ':02', 'Promethean', null, 'Android', 'Staff-WiFi', null);
      extra('kphn', '6a:1f:00:00:' + n + ':03', 'Apple', null, 'iOS', 'Staff-WiFi', null);
      extra('kgst', 'f0:18:98:00:' + n + ':04', 'Apple', null, 'Mac OS X', 'Guest-WiFi', null);
      return out;
    },

    getDevicesByMac: function (macs) {
      var want = {};
      [].concat(macs).forEach(function (m) { want[fakeMac_(m)] = true; });
      if (fakeCheck_(store, SYS, 'getDevicesByMac')) return [];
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
      return out;
    }
  };
}

function makeFakeIiqUsers_(store) {
  var SYS = 'iiqUsers';
  return {
    getUser: function (email) {
      if (fakeCheck_(store, SYS, 'getUser')) return null;
      var e = String(email || '').trim().toLowerCase();
      return store.get('iiqUsers', e) ||
        store.all('iiqUsers').filter(function (u) { return String(u.Email).toLowerCase() === e; })[0] || null;
    },
    // IIQ pages with $p / $s and answers Items + Paging; the interface keeps
    // the common { users, nextPageToken } envelope. Up to 1000 a page (assumed).
    listUsers: function (opts) {
      opts = opts || {};
      var list = fakeCheck_(store, SYS, 'listUsers') ? [] : store.all('iiqUsers');
      return fakePage_('IIQ users', list, { pageToken: opts.pageToken, maxResults: opts.maxResults }, 'users', { dflt: 100, max: 1000 });
    }
  };
}
