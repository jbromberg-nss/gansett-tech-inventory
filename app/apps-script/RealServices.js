// Real implementations: thin layers over the real APIs, used only in the real
// copy (SERVICES=real). Every method that takes a serial refuses test (FX)
// serials before anything else. Written from the research notes and the
// vendors' documentation; none has been run against a real system yet. The
// first real calls are the role test on a spare (T22) and the Management
// "Test" buttons, so each "check on first use" comment below is checked there.
//
// Settings (Script Properties, set by an admin, never in the Sheet):
//   GAdmin   none: the tool account's own OAuth token (ScriptApp.getOAuthToken)
//   PDQ      PDQ_KEY (a read-only key, devices:read)
//   Meraki   MERAKI_KEY (read-only org admin), MERAKI_ORG_ID
//   IIQ      IIQ_SITE (the subdomain), IIQ_SITE_ID, IIQ_TOKEN
//   Dell     DELL_CLIENT_ID, DELL_CLIENT_SECRET (TechDirect warranty API)
var RealServices = (function () {
  var GADMIN = 'https://admin.googleapis.com/admin/directory/v1';
  var PDQ = 'https://app.pdq.com/api';
  var PDQ_VERSION = '2026-10-20';
  var MERAKI = 'https://api.meraki.com/api/v1';

  function need(name, system) {
    var v = Settings.get(name);
    if (!v) {
      var e = Services.error(system, 0, 'notSetUp', '');
      e.message = system + ' is not set up: the ' + name + ' setting is empty (app/SETUP.md).';
      throw e;
    }
    return v;
  }
  function qs(params) {
    var out = [];
    Object.keys(params).forEach(function (k) {
      var v = params[k];
      if (v === undefined || v === null || v === '') return;
      [].concat(v).forEach(function (x) { out.push(encodeURIComponent(k) + '=' + encodeURIComponent(x)); });
    });
    return out.length ? '?' + out.join('&') : '';
  }

  // One HTTP call. 2xx: the parsed body (null when empty). 404 with
  // opts.missing: null. 429: waits Retry-After (at most 10 s, twice), then
  // fails. Redirects are followed by hand, keeping the Authorization header
  // (Meraki warns that clients drop it). Anything else: Services.error.
  function call(system, method, url, headers, body, opts) {
    opts = opts || {};
    for (var attempt = 0, hops = 0; ; ) {
      var req = { method: method, headers: headers, muteHttpExceptions: true, followRedirects: false };
      if (body !== undefined) { req.contentType = 'application/json'; req.payload = JSON.stringify(body); }
      var res;
      try { res = UrlFetchApp.fetch(url, req); }
      catch (e) { throw Services.error(system, 0, 'timeout', Core.scrub(e && e.message)); }
      var code = res.getResponseCode();
      var text = res.getContentText() || '';
      var head = res.getHeaders() || {};
      var header = function (n) { return head[n] || head[n.toLowerCase()] || ''; };
      if ((code === 301 || code === 302 || code === 307 || code === 308) && header('Location') && hops < 3) { url = header('Location'); hops++; continue; }
      if (code === 429 && attempt < 2) {
        attempt++;
        Utilities.sleep(Math.min(10, Number(header('Retry-After')) || 1) * 1000);
        continue;
      }
      if (code >= 200 && code < 300) return text ? JSON.parse(text) : null;
      if (code === 404 && opts.missing) return null;
      var reason = '';
      try {
        var j = JSON.parse(text);
        reason = (j.error && (j.error.status || (j.error.errors && j.error.errors[0] && j.error.errors[0].reason))) ||
          (j.errors && [].concat(j.errors)[0] && ([].concat(j.errors)[0].code || [].concat(j.errors)[0].title || [].concat(j.errors)[0])) || j.Message || '';
      } catch (e) { /* not JSON */ }
      throw Services.error(system, code, String(reason).slice(0, 60), 'the call was refused.');
    }
  }

  // --- GAdmin: Directory API, as the tool account -------------------------------------------
  function gadmin() {
    var hdr = function () { return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }; };
    var g = function (method, path, body, opts) { return call('GAdmin', method, GADMIN + path, hdr(), body, opts); };
    var DEV = '/customer/my_customer/devices/chromeos';

    // id: also matches partial serials, so keep only the exact one.
    function find(serial) {
      var s = String(serial).trim().toUpperCase();
      var page = g('GET', DEV + qs({ query: 'id:' + s, projection: 'FULL', maxResults: 100 }));
      return ((page && page.chromeosdevices) || []).filter(function (d) { return String(d.serialNumber).toUpperCase() === s; })[0] || null;
    }
    function mustFind(serial) {
      var d = find(serial);
      if (!d) throw Services.error('GAdmin', 404, 'notFound', 'no ChromeOS device with that serial.');
      return d;
    }
    var REASONS = { retiring_device: 'RETIRING_DEVICE', same_model_replacement: 'SAME_MODEL_REPLACEMENT',
      different_model_replacement: 'DIFFERENT_MODEL_REPLACEMENT', upgrade_transfer: 'UPGRADE_TRANSFER' };
    function ouPath(p) { return String(p).replace(/^\//, '').split('/').map(encodeURIComponent).join('/'); }

    return {
      getDevice: function (serial) { Services.refuseFixtureSerials('GAdmin', serial); return find(serial); },
      listDevices: function (o) {
        o = o || {};
        var page = g('GET', DEV + qs({ maxResults: o.maxResults || 100, pageToken: o.pageToken, query: o.query, orgUnitPath: o.orgUnitPath,
          includeChildOrgunits: o.includeChildOrgunits ? 'true' : '', projection: 'FULL' })) || {};
        return { chromeosdevices: page.chromeosdevices || [], nextPageToken: page.nextPageToken || undefined };
      },
      patchDevice: function (serial, fields) {
        Services.refuseFixtureSerials('GAdmin', serial);
        var d = mustFind(serial);
        var body = {};
        ['annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes'].forEach(function (k) { if (k in fields) body[k] = fields[k]; });
        return g('PATCH', DEV + '/' + encodeURIComponent(d.deviceId) + qs({ projection: 'FULL' }), body);
      },
      // Google takes 50 device IDs a call. A call's devices share its result:
      // done, refused (4xx: Google said no), or unknown (5xx or timeout: check it).
      moveDevices: function (serials, orgUnit) {
        Services.refuseFixtureSerials('GAdmin', serials);
        var out = [];
        var ids = [];
        serials.forEach(function (s) {
          try { ids.push({ serial: s, id: mustFind(s).deviceId }); }
          catch (e) { out.push({ serial: s, result: e.status === 404 ? 'refused' : 'unknown', reason: e.reason || e.message }); }
        });
        for (var i = 0; i < ids.length; i += 50) {
          var chunk = ids.slice(i, i + 50);
          var result = 'done', reason = '';
          try { g('POST', DEV + '/moveDevicesToOu' + qs({ orgUnitPath: orgUnit }), { deviceIds: chunk.map(function (c) { return c.id; }) }); }
          catch (e) { result = e.status >= 400 && e.status < 500 ? 'refused' : 'unknown'; reason = e.reason || e.message; }
          chunk.forEach(function (c) { out.push(reason ? { serial: c.serial, result: result, reason: reason } : { serial: c.serial, result: result }); });
        }
        return out;
      },
      // chromeosdevices.action is deprecated; batchChangeStatus replaces it.
      // Check on first use (T22): the result shape per device.
      deprovisionDevice: function (serial, reason) {
        Services.refuseFixtureSerials('GAdmin', serial);
        var d = mustFind(serial);
        var r = g('POST', DEV + ':batchChangeStatus', { deviceIds: [d.deviceId],
          changeChromeOsDeviceStatusAction: 'CHANGE_CHROME_OS_DEVICE_STATUS_ACTION_DEPROVISION',
          deprovisionReason: 'DEPROVISION_REASON_' + (REASONS[reason] || 'RETIRING_DEVICE') }) || {};
        var one = (r.changeChromeOsDeviceStatusResults || [])[0] || {};
        if (one.error) throw Services.error('GAdmin', Number(one.error.code) || 400, String(one.error.message || '').slice(0, 60), 'deprovision was refused.');
        return find(serial) || Object.assign({}, d, { status: 'DEPROVISIONED' });
      },
      getUser: function (email) { return g('GET', '/users/' + encodeURIComponent(email) + qs({ projection: 'basic' }), undefined, { missing: true }); },
      listUsers: function (o) {
        o = o || {};
        var page = g('GET', '/users' + qs({ customer: 'my_customer', maxResults: o.maxResults || 500, pageToken: o.pageToken, query: o.query, projection: 'basic' })) || {};
        return { users: page.users || [], nextPageToken: page.nextPageToken || undefined };
      },
      listOrgUnits: function (o) {
        o = o || {};
        var r = g('GET', '/customer/my_customer/orgunits' + qs({ orgUnitPath: o.orgUnitPath, type: o.type || 'all' })) || {};
        return { organizationUnits: r.organizationUnits || [] };
      },
      getOrgUnit: function (pathOrId) {
        var key = /^id:/.test(pathOrId) ? encodeURIComponent(pathOrId) : ouPath(pathOrId);
        return g('GET', '/customer/my_customer/orgunits/' + key, undefined, { missing: true });
      },
      insertOrgUnit: function (o) {
        var body = { name: o.name, description: o.description || '' };
        if (o.parentOrgUnitId) body.parentOrgUnitId = o.parentOrgUnitId; else body.parentOrgUnitPath = o.parentOrgUnitPath || '/';
        return g('POST', '/customer/my_customer/orgunits', body);
      }
    };
  }

  // --- PDQ Connect: the current API (2026-10-20), read only ---------------------------------
  // Records come back as the interface's flat legacy shape, so Copies and the
  // fakes need no change. Check on first use: the serialNumber filter syntax.
  function pdq() {
    var hdr = function () { return { Authorization: 'Bearer ' + need('PDQ_KEY', 'PDQ'), 'x-pdq-api-version': PDQ_VERSION }; };
    function flat(item) {
      var a = item.attributes || item;
      return { id: item.id, name: a.name, hostname: a.hostname, serialNumber: a.serialNumber, model: a.model,
        currentUser: a.currentUser || null, lastUser: a.lastUser || null, lastSeenAt: a.lastCheckinTime || a.lastSeenAt || '',
        macAddress: a.macAddress || '', chassis: [].concat(a.chassis || []).join(', ') };
    }
    function after(links) {
      var m = links && links.next && /[?&]page(?:%5B|\[)after(?:%5D|\])=([^&]+)/.exec(links.next);
      return m ? decodeURIComponent(m[1]) : undefined;
    }
    return {
      getDevice: function (serial) {
        Services.refuseFixtureSerials('PDQ', serial);
        var s = String(serial).trim().toUpperCase();
        var r = call('PDQ', 'GET', PDQ + '/devices' + qs({ 'filter[serialNumber]': s, 'page[size]': 10 }), hdr()) || {};
        var hit = (r.data || []).map(flat).filter(function (d) { return String(d.serialNumber).toUpperCase() === s; })[0];
        return hit || null;
      },
      listDevices: function (o) {
        o = o || {};
        var r = call('PDQ', 'GET', PDQ + '/devices' + qs({ 'page[size]': Math.min(o.maxResults || 100, 100), 'page[after]': o.pageToken }), hdr()) || {};
        return { data: (r.data || []).map(flat), nextPageToken: after(r.links) };
      }
    };
  }

  // --- Meraki Dashboard API, read only (research/meraki-lookup.md) --------------------------
  function meraki() {
    var hdr = function () { return { Authorization: 'Bearer ' + need('MERAKI_KEY', 'Meraki') }; };
    var org = function () { return encodeURIComponent(need('MERAKI_ORG_ID', 'Meraki')); };
    return {
      searchClient: function (mac) {
        return call('Meraki', 'GET', MERAKI + '/organizations/' + org() + '/clients/search' + qs({ mac: String(mac).toLowerCase() }), hdr(), undefined, { missing: true });
      },
      getDevicesByMac: function (macs) {
        if (!macs || !macs.length) return [];
        return call('Meraki', 'GET', MERAKI + '/organizations/' + org() + '/devices' + qs({ 'macs[]': macs.map(function (m) { return String(m).toLowerCase(); }) }), hdr()) || [];
      },
      listNetworks: function () {
        return call('Meraki', 'GET', MERAKI + '/organizations/' + org() + '/networks' + qs({ perPage: 1000 }), hdr()) || [];
      },
      // One page of up to 5000 clients seen in the last 7 days. Check on first
      // use: a network with more clients than that needs the Link header's next page.
      listNetworkClients: function (networkId) {
        return call('Meraki', 'GET', MERAKI + '/networks/' + encodeURIComponent(networkId) + '/clients' + qs({ timespan: 604800, perPage: 5000 }), hdr()) || [];
      }
    };
  }

  // --- IIQ users, read only (IIQ Sync research/iiq-api.md) ----------------------------------
  // The light list has no Grade; Copies.personRow then works the grade out
  // from the class year in the email, marked "guessed".
  function iiqUsers() {
    function base() { return 'https://' + need('IIQ_SITE', 'IIQ users').replace(/[^a-z0-9-]/gi, '') + '.incidentiq.com/api/v1.0'; }
    function hdr() { return { SiteId: need('IIQ_SITE_ID', 'IIQ users'), Authorization: 'Bearer ' + need('IIQ_TOKEN', 'IIQ users'), Client: 'WebBrowser' }; }
    return {
      // search/v2 is fuzzy and answers for users who don't exist: keep only an exact email.
      getUser: function (email) {
        var e = String(email).trim().toLowerCase();
        var r = call('IIQ users', 'POST', base() + '/search/v2', hdr(), { Query: e, Facets: 4, IncludeMatchedItem: false }) || {};
        var items = (r.Item && r.Item.Users) || r.Items || r.Users || [];
        var hit = items.filter(function (u) { return String(u.Email || '').toLowerCase() === e; })[0];
        if (!hit || !hit.UserId) return null;
        var full = call('IIQ users', 'GET', base() + '/users/' + encodeURIComponent(hit.UserId), hdr(), undefined, { missing: true });
        return full ? (full.Item || full) : null;
      },
      listUsers: function (o) {
        o = o || {};
        var p = Number(o.pageToken || 0);
        var r = call('IIQ users', 'POST', base() + '/users/list' + qs({ $p: p, $s: Math.min(o.maxResults || 1000, 1000) }), hdr(), {}) || {};
        var paging = r.Paging || {};
        return { users: r.Items || [], nextPageToken: paging.PageCount && p + 1 < paging.PageCount ? String(p + 1) : undefined };
      }
    };
  }

  // --- Dell warranty API (research/dell-warranty-api.md) ------------------------------------
  // Endpoints from Dell's forum answers; the reference sits behind the
  // TechDirect sign-in. Check on first use: the token form, its lifetime and
  // the servicetags parameter. A token is fetched once per run.
  var DELL = 'https://apigtwb2c.us.dell.com';
  function dell() {
    var token = '';
    function auth() {
      if (token) return token;
      var res;
      try {
        res = UrlFetchApp.fetch(DELL + '/auth/oauth/v2/token', { method: 'post', muteHttpExceptions: true,
          payload: { grant_type: 'client_credentials', client_id: need('DELL_CLIENT_ID', 'Dell'), client_secret: need('DELL_CLIENT_SECRET', 'Dell') } });
      } catch (e) { if (e && e.status === 0 && e.reason === 'notSetUp') throw e; throw Services.error('Dell', 0, 'timeout', Core.scrub(e && e.message)); }
      if (res.getResponseCode() !== 200) throw Services.error('Dell', res.getResponseCode(), 'token', 'the key was refused.');
      token = JSON.parse(res.getContentText()).access_token;
      return token;
    }
    return {
      getWarranties: function (tags) {
        if (tags.length > 100) throw Services.error('Dell', 400, 'tooMany', 'at most 100 service tags a call.');
        Services.refuseFixtureSerials('Dell', tags);
        return call('Dell', 'GET', DELL + '/PROD/sbil/eapi/v5/asset-entitlements' + qs({ servicetags: tags.join(',') }), { Authorization: 'Bearer ' + auth() }) || [];
      }
    };
  }

  return { gadmin: gadmin, pdq: pdq, meraki: meraki, iiqUsers: iiqUsers, dell: dell };
})();
