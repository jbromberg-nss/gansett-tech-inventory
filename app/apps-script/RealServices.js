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
//   Drive    none: the tool account's own OAuth token (reading an imported Sheet or Excel file, sharing an export)
//   Mail     none: MailApp, as the tool account (the script.send_mail scope)
//   GADMIN_PATCH_CHUNK (optional, 1 to 100, start 20): how many patches patchDevices sends together in one UrlFetchApp.fetchAll
var RealServices = (function () {
  var GADMIN = 'https://admin.googleapis.com/admin/directory/v1';
  var PDQ = 'https://app.pdq.com/api';
  var PDQ_VERSION = '2026-10-20';
  var MERAKI = 'https://api.meraki.com/api/v1';
  var MERAKI_MACS_PER_CALL = 40;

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

  // Google's own backoff for a rate limit (Directory API limits page): 1, 2, 4, 8, 16 seconds, each with up to a second more at
  // random. It applies to 429 and to the 403 rate-limit reasons, and (twice) to a read that met a server error or no answer.
  var BACKOFF_S = [1, 2, 4, 8, 16];
  function backoffMs(attempt) { return BACKOFF_S[Math.min(attempt, BACKOFF_S.length - 1)] * 1000 + Math.floor(Math.random() * 1000); }
  // Google answers some rate limits with 403 and a reason; Drive adds sharingRateLimitExceeded; RESOURCE_EXHAUSTED is the status word for one.
  var RATE_LIMIT_REASONS = /^(userRateLimitExceeded|quotaExceeded|rateLimitExceeded|sharingRateLimitExceeded|RESOURCE_EXHAUSTED)$/;
  function rateLimited(code, reason) { return code === 429 || (code === 403 && RATE_LIMIT_REASONS.test(reason)); }
  // No call may hang until the 6-minute run limit (UrlFetchApp's own default is 360 s): a call that gives up in a minute reaches the
  // "timeout means unknown" branches, which a killed run never would.
  var TIMEOUT_S = 60;
  var RETRY_READS = 2;

  // The reason in an error body, as short text ('' when there is none). Google's answers can carry all three of errors[0].reason
  // ("userRateLimitExceeded", the documented words), details[].reason (ErrorInfo) and status (a google.rpc word such as
  // PERMISSION_DENIED, which says less: a 403 rate limit, a missing role and an API that is not turned on all read the same); the
  // most specific wins.
  // Kept only when it is one code word ('rateLimitExceeded', 'PERMISSION_DENIED'): a system's own sentence ("User Max Chilton is
  // inactive") can name a person, and the reason goes into the message a failed call throws.
  function word(x) { var r = String(x || ''); return /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/.test(r) ? r : ''; }
  function reasonOf(text) {
    try {
      var j = JSON.parse(text);
      var e = j.error;
      if (e && typeof e === 'object') {
        var first = e.errors && e.errors[0] && e.errors[0].reason;
        if (first) return word(first);
        var detail = [].concat(e.details || []).filter(function (d) { return d && d.reason; })[0];
        if (detail) return word(detail.reason);
        if (e.status) return word(e.status);
      }
      var list = j.errors && [].concat(j.errors)[0];
      return word((list && (list.code || list.title || list)) || j.Message);
    } catch (err) { return ''; /* not JSON */ }
  }
  // What a person is told for the answers that mean "set up wrong", in words for the owner (the reason stays in the message too).
  var HINTS = {
    accessNotConfigured: 'the API is not turned on for this script (app/SETUP.md, \u201cMake the folder, the Sheet and the script\u201d: the Services list must show it).',
    insufficientPermissions: 'the script lacks a permission: the manifest was not replaced, or the permission screen was not accepted.',
    forbidden: 'Google refused: the tool account\u2019s role does not allow this (or the item is outside its grant).',
    authError: 'Google did not accept the sign-in: run a function in the editor and accept the permission screen again.',
    UNAUTHENTICATED: 'Google did not accept the sign-in: run a function in the editor and accept the permission screen again.'
  };

  // One HTTP call. 2xx: the parsed body (null when empty). 404 with
  // opts.missing: null. 429: waits Retry-After (at most 10 s, twice), then
  // fails; with opts.backoff (the batch writes of the drain, T75) a rate limit
  // waits Google's own schedule instead (BACKOFF_S) and tries up to five times more.
  // A read (GET, or opts.read for a POST that only asks) is also tried again, twice, after a server error (5xx), no answer, or a 403
  // rate limit: Google documents 503 backendError while paging a long list, and a night's copy must not end on one. A write is sent again
  // after a 5xx or no answer only when the caller says it is safe to (opts.retryWrite: the same value written twice, the same OU moved to
  // twice; a deprovision, whose second try may find the device already done: see deprovisionDevices); otherwise it may have landed, which
  // the caller's "unknown" answer says. opts.note, an object, gets note.retried = true when a 5xx or no answer was tried again.
  // Redirects are followed by hand, keeping the Authorization header (Meraki warns that clients drop it) but only to the host the call
  // went to, or for Meraki to another *.meraki.com host (its shards): a redirect anywhere else would carry the API key or the tool
  // account's token to a stranger, so it is an error (review 2, m4). Anything else: Services.error.
  function hostOf(url) {
    var m = /^https:\/\/([a-z0-9.-]+)(?::\d+)?(?:[\/?#]|$)/i.exec(String(url));
    return m ? m[1].toLowerCase() : '';
  }
  /** @return {string} where a redirect from `from` to `to` goes: '' when the key may not follow it */
  function redirectTarget(system, from, to) {
    var target = /^\/(?!\/)/.test(to) ? 'https://' + hostOf(from) + to : String(to);
    var host = hostOf(target);
    if (!host) return '';
    return host === hostOf(from) || (system === 'Meraki' && /(^|\.)meraki\.com$/.test(host)) ? target : '';
  }
  function call(system, method, url, headers, body, opts) {
    opts = opts || {};
    var read = !!opts.read || method === 'GET';
    var again5 = read || !!opts.retryWrite; // may a server error or no answer be tried again?
    for (var attempt = 0, flaky = 0, hops = 0; ; ) {
      var req = { method: method, headers: headers, muteHttpExceptions: true, followRedirects: false, timeoutSeconds: TIMEOUT_S };
      if (body !== undefined) { req.contentType = 'application/json'; req.payload = JSON.stringify(body); }
      var res;
      try { res = UrlFetchApp.fetch(url, req); }
      catch (e) {
        // A used-up daily quota throws too, and waiting a second does not help it.
        var quota = /too many times|quota/i.test(String(e && e.message));
        if (again5 && !quota && flaky < RETRY_READS) { Utilities.sleep(backoffMs(flaky)); flaky++; if (opts.note) opts.note.retried = true; continue; }
        throw Services.error(system, 0, quota ? 'quota' : 'timeout', Core.scrub(e && e.message));
      }
      var code = res.getResponseCode();
      var text = res.getContentText() || '';
      var head = res.getHeaders() || {};
      var header = function (n) { return head[n] || head[n.toLowerCase()] || ''; };
      if ((code === 301 || code === 302 || code === 307 || code === 308) && header('Location') && hops < 3) {
        var target = redirectTarget(system, url, header('Location'));
        if (!target) throw Services.error(system, code, 'redirect', 'the call was redirected to another host, which was not followed.');
        url = target; hops++; continue;
      }
      var reason403 = code === 403 ? reasonOf(text) : '';
      if (opts.backoff && attempt < BACKOFF_S.length && rateLimited(code, reason403)) {
        Utilities.sleep(backoffMs(attempt));
        attempt++;
        continue;
      }
      if (!opts.backoff && code === 429 && attempt < 2) {
        attempt++;
        Utilities.sleep(Math.min(10, Number(header('Retry-After')) || 1) * 1000);
        continue;
      }
      if (!opts.backoff && read && code === 403 && rateLimited(code, reason403) && attempt < 2) { Utilities.sleep(backoffMs(attempt)); attempt++; continue; }
      if (again5 && code >= 500 && flaky < RETRY_READS) { Utilities.sleep(backoffMs(flaky)); flaky++; if (opts.note) opts.note.retried = true; continue; }
      if (code >= 200 && code < 300) {
        if (!text) return null;
        // A 200 that is a sign-in or error page, not JSON, must say so: a bare SyntaxError names no system.
        try { return JSON.parse(text); } catch (e) { throw Services.error(system, code, 'notJson', 'the answer was not JSON (a sign-in or error page?).'); }
      }
      if (code === 404 && opts.missing) return null;
      var reason = String(code === 403 ? reason403 : reasonOf(text)).slice(0, 60);
      // Meraki answers a wrong organization ID, or a key with no access to it, with 404: the same as for an address that is not there.
      var hint = HINTS[reason] || (system === 'Meraki' && code === 404 ? 'Meraki answers 404 for a wrong organization ID or a key with no access to it.'
        : code >= 500 ? 'the system could not answer.' : 'the call was refused.');
      throw Services.error(system, code, reason, hint);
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

    var api = {
      getDevice: function (serial) { Services.refuseFixtureSerials('GAdmin', serial); return find(serial); },
      // Many reads (the write queue reads Google Admin before it writes): the device's own record by the ID the caller has (the nightly copy's),
      // through UrlFetchApp.fetchAll in chunks as patchDevices sends them, with the same waits and tries for a rate limit and a server error. A
      // device whose ID Google no longer knows (404) is searched for by its serial; one that has no ID is searched for at once. The answer
      // per device is { result: 'done', device } (device null: Google Admin has none) or { result: 'unknown', status, reason } (no clear answer);
      // two or more devices that all end in the same server error or spent rate limit in one request group share a `call` tag, as the writes do.
      getDevices: function (items) {
        items = [].concat(items || []);
        Services.refuseFixtureSerials('GAdmin', items.map(function (it) { return it.serial; }));
        var out = new Array(items.length), pending = [], failedCalls = {};
        var search = function (i, serial) {
          try { out[i] = { serial: serial, result: 'done', device: find(serial) }; }
          catch (e) { out[i] = { serial: serial, result: 'unknown', status: e.status || 0, reason: e.reason || '' }; }
        };
        items.forEach(function (it, i) {
          var serial = String(it.serial).trim().toUpperCase();
          if (it.deviceId) pending.push({ i: i, serial: serial, id: it.deviceId }); else search(i, serial);
        });
        var chunk = Math.max(1, Math.min(100, Number(Settings.get('GADMIN_PATCH_CHUNK')) || 20));
        for (var attempt = 0; pending.length; attempt++) {
          var again = [], shrink = false;
          for (var at = 0; at < pending.length; at += chunk) {
            var part = pending.slice(at, at + chunk), res;
            try {
              res = UrlFetchApp.fetchAll(part.map(function (p) {
                return { url: GADMIN + DEV + '/' + encodeURIComponent(p.id) + qs({ projection: 'FULL' }), method: 'GET', headers: hdr(), muteHttpExceptions: true, followRedirects: false, timeoutSeconds: TIMEOUT_S };
              }));
            } catch (e) {
              var quota = /too many times|quota/i.test(String(e && e.message));
              part.forEach(function (p) {
                p.flaky = p.flaky || 0;
                if (!quota && p.flaky < RETRY_READS) { p.flaky++; again.push(p); return; }
                out[p.i] = { serial: p.serial, result: 'unknown', status: 0, reason: quota ? 'quota' : 'timeout', call: 'r' + attempt + ':' + at };
              });
              continue;
            }
            part.forEach(function (p, k) {
              var code = res[k].getResponseCode();
              var text = res[k].getContentText() || '';
              var reason = code >= 200 && code < 300 ? '' : reasonOf(text);
              p.flaky = p.flaky || 0;
              if (code >= 200 && code < 300) {
                var dev = null;
                try { dev = text ? JSON.parse(text) : null; } catch (e) { dev = null; }
                out[p.i] = dev ? { serial: p.serial, result: 'done', device: dev } : { serial: p.serial, result: 'unknown', status: code, reason: 'noBody' };
              } else if (code === 404) search(p.i, p.serial);
              else if (rateLimited(code, code === 403 ? reason : '') && attempt < BACKOFF_S.length) { again.push(p); shrink = true; }
              else if (code >= 500 && p.flaky < RETRY_READS) { p.flaky++; again.push(p); }
              else {
                out[p.i] = { serial: p.serial, result: 'unknown', status: code, reason: reason.slice(0, 60) };
                if (code >= 500 || rateLimited(code, code === 403 ? reason : '')) { var tag = 'r' + attempt + ':' + at + ':' + code; (failedCalls[tag] = failedCalls[tag] || []).push(p.i); }
              }
            });
          }
          pending = again;
          if (pending.length) { if (shrink) chunk = Math.max(1, Math.floor(chunk / 2)); Utilities.sleep(backoffMs(attempt)); }
        }
        Object.keys(failedCalls).forEach(function (tag) { if (failedCalls[tag].length > 1) failedCalls[tag].forEach(function (i) { out[i].call = tag; }); });
        return out;
      },
      listDevices: function (o) {
        o = o || {};
        var page = g('GET', DEV + qs({ maxResults: o.maxResults || 100, pageToken: o.pageToken, query: o.query, orgUnitPath: o.orgUnitPath,
          includeChildOrgunits: o.includeChildOrgunits ? 'true' : '', projection: 'FULL' })) || {};
        return { chromeosdevices: page.chromeosdevices || [], nextPageToken: page.nextPageToken || undefined };
      },
      // deviceId: the ID getDevice returned a moment ago; given, the write needs no search of its own (B1).
      patchDevice: function (serial, fields, deviceId) {
        Services.refuseFixtureSerials('GAdmin', serial);
        var id = deviceId || mustFind(serial).deviceId;
        var body = {};
        ['annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes'].forEach(function (k) { if (k in fields) body[k] = fields[k]; });
        // Writing the same four values twice does no harm, so a server error or a rate limit is waited out and tried again, as in the drain.
        return g('PATCH', DEV + '/' + encodeURIComponent(id) + qs({ projection: 'FULL' }), body, { backoff: true, retryWrite: true });
      },
      // Google takes 50 device IDs a call. A call's devices share its result:
      // done, refused (4xx: Google said no), or unknown (5xx or timeout: check it).
      // known: { serial: deviceId } for the devices whose ID the caller already has; those are not searched for.
      moveDevices: function (serials, orgUnit, known) {
        Services.refuseFixtureSerials('GAdmin', serials);
        var out = [];
        var ids = [];
        serials.forEach(function (s) {
          if (known && known[s]) { ids.push({ serial: s, id: known[s] }); return; }
          try { ids.push({ serial: s, id: mustFind(s).deviceId }); }
          catch (e) { out.push({ serial: s, result: e.status === 404 ? 'refused' : 'unknown', status: e.status, reason: e.reason || e.message }); }
        });
        for (var i = 0; i < ids.length; i += 50) {
          var chunk = ids.slice(i, i + 50);
          var result = 'done', reason = '', status = 0;
          try { g('POST', DEV + '/moveDevicesToOu' + qs({ orgUnitPath: orgUnit }), { deviceIds: chunk.map(function (c) { return c.id; }) }, { backoff: true, retryWrite: true }); }
          catch (e) { result = e.status >= 400 && e.status < 500 ? 'refused' : 'unknown'; reason = e.reason || e.message; status = e.status; }
          chunk.forEach(function (c) { out.push(reason ? { serial: c.serial, result: result, status: status, reason: reason, call: 'm' + i } : { serial: c.serial, result: result }); });
        }
        return out;
      },
      // chromeosdevices.action is deprecated; batchChangeStatus replaces it. One device is one item of the batch call below: there is one
      // reader of its answer, so the one-device path and the many-device path can never read the same answer two ways. Check on first
      // use (T22): the result shape per device.
      deprovisionDevice: function (serial, reason, deviceId) {
        Services.refuseFixtureSerials('GAdmin', serial);
        var d = deviceId ? { deviceId: deviceId, serialNumber: String(serial).trim().toUpperCase() } : mustFind(serial);
        var one = api.deprovisionDevices([{ serial: serial, deviceId: d.deviceId }], reason)[0] || { result: 'unknown', reason: 'noAnswer' };
        if (one.result !== 'done') {
          // refused: Google said no (4xx, or a per-device refusal); anything else is "unknown": it may or may not have happened.
          var status = one.result === 'refused' ? (one.status >= 400 && one.status < 500 ? one.status : 400) : one.status >= 500 ? one.status : 0;
          throw Services.error('GAdmin', status, String(one.reason || '').slice(0, 60), one.result === 'refused' ? 'deprovision was refused.' : 'Google gave no clear answer to the deprovision.');
        }
        // With the caller's ID there was no search before, and there is none after: the status is what the POST just set.
        return (deviceId ? null : find(serial)) || Object.assign({}, d, { status: 'DEPROVISIONED' });
      },
      // Many patches (T75): the ids come from the caller (the nightly copy) or are searched for one by one. They go out through
      // UrlFetchApp.fetchAll in chunks (GADMIN_PATCH_CHUNK, start 20; Google states no maximum). A request answered with a rate limit is
      // sent again after Google's backoff, with a smaller chunk; every other answer is that device's result: 2xx done, 4xx refused,
      // 5xx unknown. A chunk that throws (a timeout) is unknown for all of it: some may have landed, and its answers share one `call` tag.
      // `items.stillWanted(serials)`, when set, is asked before each chunk goes out and answers { serial: true } for the ones still wanted;
      // the others are answered 'skipped' and nothing is sent for them (the Waiting queue's Reject, see GAdminQueue.guard_).
      patchDevices: function (items) {
        var keep = items && items.stillWanted;
        items = [].concat(items || []);
        Services.refuseFixtureSerials('GAdmin', items.map(function (it) { return it.serial; }));
        var out = new Array(items.length);
        var pending = [];
        items.forEach(function (it, i) {
          var body = {};
          ['annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes'].forEach(function (k) { if (it.fields && k in it.fields) body[k] = it.fields[k]; });
          var id = it.deviceId;
          if (!id) {
            try { id = mustFind(it.serial).deviceId; } catch (e) {
              out[i] = { serial: String(it.serial).trim().toUpperCase(), result: e.status === 404 ? 'refused' : 'unknown', status: e.status, reason: e.reason || '' };
              return;
            }
          }
          pending.push({ i: i, serial: String(it.serial).trim().toUpperCase(), id: id, body: body });
        });
        var chunk = Math.max(1, Math.min(100, Number(Settings.get('GADMIN_PATCH_CHUNK')) || 20));
        var failedCalls = {};
        for (var attempt = 0; pending.length; attempt++) {
          var again = [], shrink = false;
          for (var at = 0; at < pending.length; at += chunk) {
            var part = pending.slice(at, at + chunk);
            if (keep) {
              var wanted = keep(part.map(function (p) { return p.serial; }));
              part = part.filter(function (p) {
                if (wanted[p.serial]) return true;
                out[p.i] = { serial: p.serial, result: 'skipped' };
                return false;
              });
              if (!part.length) continue;
            }
            var res;
            try {
              res = UrlFetchApp.fetchAll(part.map(function (p) {
                return { url: GADMIN + DEV + '/' + encodeURIComponent(p.id), method: 'PATCH', headers: hdr(), contentType: 'application/json',
                  payload: JSON.stringify(p.body), muteHttpExceptions: true, followRedirects: false, timeoutSeconds: TIMEOUT_S };
              }));
            } catch (e) {
              // No answer at all for the chunk. Some may have landed, and the same values written again do no harm: tried again, twice,
              // unless the day's quota of calls is used up (then waiting does not help). What is left is "unknown" for all of it, one call.
              var quota = /too many times|quota/i.test(String(e && e.message));
              part.forEach(function (p) {
                p.flaky = p.flaky || 0;
                if (!quota && p.flaky < RETRY_READS) { p.flaky++; again.push(p); return; }
                out[p.i] = { serial: p.serial, result: 'unknown', status: 0, reason: quota ? 'quota' : 'timeout', call: 'c' + attempt + ':' + at };
              });
              continue;
            }
            part.forEach(function (p, k) {
              var code = res[k].getResponseCode();
              var reason = code >= 200 && code < 300 ? '' : reasonOf(res[k].getContentText() || '');
              p.flaky = p.flaky || 0;
              if (code >= 200 && code < 300) out[p.i] = { serial: p.serial, result: 'done' };
              else if (rateLimited(code, code === 403 ? reason : '') && attempt < BACKOFF_S.length) { again.push(p); shrink = true; }
              else if (code >= 500 && p.flaky < RETRY_READS) { p.flaky++; again.push(p); } // the same values again do no harm
              else {
                out[p.i] = { serial: p.serial, result: code >= 400 && code < 500 ? 'refused' : 'unknown', status: code, reason: reason.slice(0, 60) };
                // A server error or a spent rate limit that met several devices of one chunk is one failed call, not several (the drain counts it once).
                if (code >= 500 || rateLimited(code, code === 403 ? reason : '')) { var tag = 'c' + attempt + ':' + at + ':' + code; (failedCalls[tag] = failedCalls[tag] || []).push(p.i); }
              }
            });
          }
          pending = again;
          // A rate limit asks for a smaller chunk; a server error keeps the chunk whole, so the devices of one failed call keep one tag.
          if (pending.length) { if (shrink) chunk = Math.max(1, Math.floor(chunk / 2)); Utilities.sleep(backoffMs(attempt)); }
        }
        Object.keys(failedCalls).forEach(function (tag) { if (failedCalls[tag].length > 1) failedCalls[tag].forEach(function (i) { out[i].call = tag; }); });
        return out;
      },
      // Deprovision many (T75): one batchChangeStatus call for each 50, each device's own error read from the answer.
      deprovisionDevices: function (items, reason) {
        items = [].concat(items || []);
        Services.refuseFixtureSerials('GAdmin', items.map(function (it) { return it.serial; }));
        var out = new Array(items.length); // one answer for each item, in the caller's order
        var ready = [];
        items.forEach(function (it, at) {
          var serial = String(it.serial).trim().toUpperCase();
          var id = it.deviceId;
          if (!id) {
            try { id = mustFind(serial).deviceId; } catch (e) { out[at] = { serial: serial, result: e.status === 404 ? 'refused' : 'unknown', status: e.status, reason: e.reason || '' }; return; }
          }
          ready.push({ serial: serial, id: id, at: at });
        });
        for (var i = 0; i < ready.length; i += 50) {
          var part = ready.slice(i, i + 50);
          var by = {};
          var note = {};
          try {
            // Sent again after a server error or no answer: the first try may have landed, so a "failed precondition" (9) to the second
            // means the device is deprovisioned already, which is what was asked (read below).
            var r = g('POST', DEV + ':batchChangeStatus', { deviceIds: part.map(function (p) { return p.id; }),
              changeChromeOsDeviceStatusAction: 'CHANGE_CHROME_OS_DEVICE_STATUS_ACTION_DEPROVISION',
              deprovisionReason: 'DEPROVISION_REASON_' + (REASONS[reason] || 'RETIRING_DEVICE') }, { backoff: true, retryWrite: true, note: note }) || {};
            (r.changeChromeOsDeviceStatusResults || []).forEach(function (x) { by[x.deviceId] = x; });
          } catch (e) {
            // The whole call failed: 4xx, Google said no; anything else (5xx, timeout), it may have landed.
            part.forEach(function (p) { out[p.at] = { serial: p.serial, result: e.status >= 400 && e.status < 500 ? 'refused' : 'unknown', status: e.status, reason: e.reason || '', call: 'd' + i }; });
            continue;
          }
          part.forEach(function (p) {
            var x = by[p.id];
            // No result for the device is no confirmation: "unknown", and the next nightly copy shows whether it landed.
            if (!x) { out[p.at] = { serial: p.serial, result: 'unknown', reason: 'noAnswer' }; return; }
            if (!x.error) { out[p.at] = { serial: p.serial, result: 'done' }; return; }
            if (note.retried && Number(x.error.code) === 9) { out[p.at] = { serial: p.serial, result: 'done' }; return; } // the first try had landed
            // The code is a google.rpc.Code (3 invalid argument, 5 not found, 7 permission denied, 9 failed precondition; 14 unavailable...)
            // or an HTTP status. Codes that mean "try again" or "who knows" (1, 2, 4, 8, 10, 13, 14, 15, and any 5xx) are unknown; the rest
            // are Google saying no.
            var c = Number(x.error.code);
            var trouble = c >= 500 || [1, 2, 4, 8, 10, 13, 14, 15].indexOf(c) >= 0 ||
              /^(CANCELLED|UNKNOWN|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED|ABORTED|INTERNAL|UNAVAILABLE|DATA_LOSS)$/.test(String(x.error.status || ''));
            out[p.at] = { serial: p.serial, result: trouble ? 'unknown' : 'refused', status: c, reason: String(x.error.message || '').slice(0, 60) };
          });
        }
        return out;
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
      }
    };
    return api;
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
        // PDQ's string filters match exactly, so the serial goes as it was given (the record holds hardware serials in upper case, which is
        // how PDQ holds them too; a device PDQ keeps in mixed case, such as a virtual machine, is read by the nightly copy, which lists all).
        var s = String(serial).trim();
        var r = call('PDQ', 'GET', PDQ + '/devices' + qs({ 'filter[serialNumber]': s, 'page[size]': 10 }), hdr()) || {};
        var hit = (r.data || []).map(flat).filter(function (d) { return String(d.serialNumber).toUpperCase() === s.toUpperCase(); })[0];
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
      // 40 MACs a call at most: each is about 40 characters of address, and a URL may hold 2,082.
      getDevicesByMac: function (macs) {
        var out = [];
        macs = [].concat(macs || []);
        for (var i = 0; i < macs.length; i += MERAKI_MACS_PER_CALL) {
          var part = macs.slice(i, i + MERAKI_MACS_PER_CALL).map(function (m) { return String(m).toLowerCase(); });
          out = out.concat(call('Meraki', 'GET', MERAKI + '/organizations/' + org() + '/devices' + qs({ 'macs[]': part }), hdr()) || []);
        }
        return out;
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
  // Two lists. POST /users/list is IIQ's light list: an IIQ employee's sample shows twelve fields and no Grade (and no IsActive or
  // IsDeleted). POST /users is the full record, which has them; the people copy reads that one (listUserRecords). Of the full record
  // only the fields the tool uses are kept, so no more of a person than before passes through memory. IIQ's reference pages could not be
  // read, so an answer with no Items list says so (`odd`) and a list that comes with no Paging object is read until a page is short.
  function iiqUsers() {
    function base() { return 'https://' + need('IIQ_SITE', 'IIQ users').replace(/[^a-z0-9-]/gi, '') + '.incidentiq.com/api/v1.0'; }
    function hdr() { return { SiteId: need('IIQ_SITE_ID', 'IIQ users'), Authorization: 'Bearer ' + need('IIQ_TOKEN', 'IIQ users'), Client: 'ApiClient' }; }
    function text(v) { return v === undefined || v === null ? undefined : typeof v === 'object' ? String(v.Name || v.Value || v.Grade || '') : String(v); }
    function slim(u) {
      return { UserId: u.UserId, Email: u.Email, FirstName: u.FirstName, LastName: u.LastName, SchoolIdNumber: u.SchoolIdNumber,
        LocationName: u.LocationName || text(u.Location), RoleName: u.RoleName || text(u.Role), Grade: text(u.Grade), IsActive: u.IsActive, IsDeleted: u.IsDeleted };
    }
    function page(path, o) {
      o = o || {};
      var p = Number(o.pageToken || 0), size = Math.min(o.maxResults || 1000, 1000);
      var r = call('IIQ users', 'POST', base() + path + qs({ $p: p, $s: size }), hdr(), {}, { read: true });
      // An answer that is not an object is not IIQ's list at all. An object without an Items list is read as an empty list, and says so in
      // `odd` (its keys), so the caller that finds nothing can say why instead of calling an error page an empty school.
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        throw Services.error('IIQ users', 200, 'unexpectedAnswer', 'IIQ\u2019s answer to the user list was ' + (r ? 'not an object' : 'empty') + ', so nothing was read from it.');
      }
      if (!Array.isArray(r.Items)) return { users: [], nextPageToken: undefined, odd: 'IIQ\u2019s answer had no Items list (its keys: ' + Object.keys(r).slice(0, 8).join(', ') + ').' };
      var paging = r.Paging || {};
      var next = paging.PageCount ? (p + 1 < paging.PageCount ? String(p + 1) : undefined) : (r.Items.length >= size ? String(p + 1) : undefined);
      return { users: r.Items.map(slim), nextPageToken: next };
    }
    return {
      // search/v2 is fuzzy and answers for users who don't exist: keep only an exact email.
      getUser: function (email) {
        var e = String(email).trim().toLowerCase();
        var r = call('IIQ users', 'POST', base() + '/search/v2', hdr(), { Query: e, Facets: 4, IncludeMatchedItem: false }, { read: true }) || {};
        var items = (r.Item && r.Item.Users) || r.Items || r.Users || [];
        var hit = items.filter(function (u) { return String(u.Email || '').toLowerCase() === e; })[0];
        if (!hit || !hit.UserId) return null;
        var full = call('IIQ users', 'GET', base() + '/users/' + encodeURIComponent(hit.UserId), hdr(), undefined, { missing: true });
        return full ? (full.Item || full) : null;
      },
      listUsers: function (o) { return page('/users/list', o); },
      listUserRecords: function (o) { return page('/users', o); }
    };
  }

  // --- Dell warranty API (research/dell-warranty-api.md) ------------------------------------
  // Endpoints from Dell's forum answers; the reference sits behind the TechDirect sign-in, so the token form, its lifetime and the
  // servicetags parameter are known from other people's scripts only. Check on first use. Because of that, an answer that is not what
  // those scripts show is an error that says so, never an empty list that reads as "Dell knows nothing about these devices". A token
  // is fetched once per run. The key goes in the form; if Dell refuses that (400 or 401), the same key goes once as a Basic header, the
  // other way third-party scripts send it.
  var DELL = 'https://apigtwb2c.us.dell.com';
  function dell() {
    var token = '';
    function tokenCall(headers, payload) {
      var res;
      for (var tries = 0; ; tries++) {
        try {
          // no redirects: the client secret is in the request, and a redirect would carry it to another host
          res = UrlFetchApp.fetch(DELL + '/auth/oauth/v2/token', { method: 'post', headers: headers, muteHttpExceptions: true, payload: payload, timeoutSeconds: TIMEOUT_S,
            followRedirects: false });
        } catch (e) {
          if (tries < RETRY_READS) { Utilities.sleep(backoffMs(tries)); continue; }
          throw Services.error('Dell', 0, 'timeout', Core.scrub(e && e.message));
        }
        if (res.getResponseCode() >= 500 && tries < RETRY_READS) { Utilities.sleep(backoffMs(tries)); continue; }
        return res;
      }
    }
    function auth() {
      if (token) return token;
      var id = need('DELL_CLIENT_ID', 'Dell'), secret = need('DELL_CLIENT_SECRET', 'Dell');
      var res = tokenCall({}, { grant_type: 'client_credentials', client_id: id, client_secret: secret });
      if (res.getResponseCode() === 400 || res.getResponseCode() === 401) {
        res = tokenCall({ Authorization: 'Basic ' + Utilities.base64Encode(id + ':' + secret) }, { grant_type: 'client_credentials' });
      }
      if (res.getResponseCode() !== 200) throw Services.error('Dell', res.getResponseCode(), 'token', 'the key was refused.');
      var got;
      try { got = JSON.parse(res.getContentText()); } catch (e) { got = null; }
      if (!got || !got.access_token) throw Services.error('Dell', 200, 'unexpectedAnswer', 'Dell answered the key without a token (no access_token in its answer).');
      token = got.access_token;
      return token;
    }
    return {
      getWarranties: function (tags) {
        if (tags.length > 100) throw Services.error('Dell', 400, 'tooMany', 'at most 100 service tags a call.');
        Services.refuseFixtureSerials('Dell', tags);
        var r = call('Dell', 'GET', DELL + '/PROD/sbil/eapi/v5/asset-entitlements' + qs({ servicetags: tags.join(',') }), { Authorization: 'Bearer ' + auth() });
        if (!Array.isArray(r)) throw Services.error('Dell', 200, 'unexpectedAnswer', 'Dell\u2019s answer was not a list of assets (' + (r === null ? 'empty' : typeof r) + '), so nothing was read from it.');
        r.forEach(function (a) {
          if (!a || typeof a !== 'object' || !a.serviceTag) throw Services.error('Dell', 200, 'unexpectedAnswer', 'an asset in Dell\u2019s answer has no serviceTag, so nothing was read from it.');
        });
        return r;
      }
    };
  }

  // --- Drive: reading a Sheet or an Excel file, and sharing (ADR-0005 rules 77, 78; T80) ----------
  // The tool account's own token (the drive and spreadsheets scopes are already asked for). Check on first use: that files.copy
  // converts an .xlsx when the body names the Google Sheets type, and that a share with sendNotificationEmail=false stays quiet.
  var DRIVE = 'https://www.googleapis.com/drive/v3';
  var SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
  var SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function drive() {
    var hdr = function () { return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }; };
    var d = function (method, url, body, opts) { return call('Drive', method, url, hdr(), body, opts); };
    // The first tab of a Google Sheet, cells as shown (a date as the person sees it, a formula as its result).
    function firstTab(id) {
      var info = d('GET', SHEETS + '/' + encodeURIComponent(id) + qs({ fields: 'sheets.properties(title,index)' })) || {};
      var tabs = (info.sheets || []).map(function (s) { return s.properties; }).sort(function (a, b) { return a.index - b.index; });
      if (!tabs.length) throw Services.error('Drive', 422, 'noTabs', 'the file has no tab to read.');
      var title = tabs[0].title;
      var vals = d('GET', SHEETS + '/' + encodeURIComponent(id) + '/values/' + encodeURIComponent("'" + title.replace(/'/g, "''") + "'") +
        qs({ valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'ROWS' })) || {};
      return { tab: title, tabs: tabs.length, rows: (vals.values || []).map(function (r) { return r.map(function (c) { return String(c == null ? '' : c); }); }) };
    }
    return {
      readTable: function (fileId) {
        var id = String(fileId);
        var m = d('GET', DRIVE + '/files/' + encodeURIComponent(id) + qs({ fields: 'id,name,mimeType,trashed', supportsAllDrives: 'true' }));
        if (!m || m.trashed) throw Services.error('Drive', 404, 'notFound', 'the file is not there.');
        if (m.mimeType === SHEET_MIME) return Object.assign({ name: m.name, kind: 'sheet' }, firstTab(id));
        if (m.mimeType !== XLSX_MIME && !/\.xlsx$/i.test(m.name || '')) throw Services.error('Drive', 415, 'notASheet', 'the file is not a Google Sheet or an Excel file.');
        // One-time conversion copy: made in the tool account's own Drive (not the imports folder), read, then trashed. The original is never touched.
        var copy = d('POST', DRIVE + '/files/' + encodeURIComponent(id) + '/copy' + qs({ supportsAllDrives: 'true', fields: 'id', ignoreDefaultVisibility: 'true' }),
          { name: 'Conversion copy of an import (trashed after reading)', mimeType: SHEET_MIME, parents: ['root'] });
        // ignoreDefaultVisibility: where the domain shares new files by link or with everyone, the copy would be open to that for the
        // moment it lives; this asks Drive not to apply the domain's default to it (files.copy documents the parameter).
        var out = null;
        try { out = Object.assign({ name: m.name, kind: 'xlsx' }, firstTab(copy.id)); }
        finally {
          try { d('PATCH', DRIVE + '/files/' + encodeURIComponent(copy.id) + qs({ supportsAllDrives: 'true' }), { trashed: true }); }
          catch (e) { Debug.write('warn', 'drive', 'the conversion copy was not trashed: ' + (e && e.status)); if (out) out.trashFailed = true; }
        }
        return out;
      },
      // Each address on its own: one that Drive refuses (an address outside the domain, a typo) does not stop the rest. A failure is
      // listed with Google's own status and reason and no address ever reaches a log line; a call that fails for every address is the
      // caller's to read from the list.
      shareFile: function (fileId, emails) {
        var shared = [], failed = [], seen = [];
        [].concat(emails || []).forEach(function (e) {
          var email = String(e || '').trim().toLowerCase();
          if (!email || seen.indexOf(email) >= 0) return;
          seen.push(email);
          try {
            d('POST', DRIVE + '/files/' + encodeURIComponent(String(fileId)) + '/permissions' + qs({ sendNotificationEmail: 'false', supportsAllDrives: 'true' }),
              { type: 'user', role: 'reader', emailAddress: email });
            shared.push(email);
          } catch (err) {
            failed.push({ email: email, status: Number(err && err.status) || 0, reason: String((err && err.reason) || '').slice(0, 60) });
          }
        });
        return { shared: shared, failed: failed };
      },
      // Takes the read access this tool gave an address away (Remove technician). { removed: [...], failed: n }
      unshareFile: function (fileId, emails) {
        var want = {}, removed = [], failed = 0, id = encodeURIComponent(String(fileId));
        [].concat(emails || []).forEach(function (e) { var email = String(e || '').trim().toLowerCase(); if (email) want[email] = true; });
        var list = d('GET', DRIVE + '/files/' + id + '/permissions' + qs({ fields: 'permissions(id,emailAddress,role)', supportsAllDrives: 'true', pageSize: 100 }));
        ((list && list.permissions) || []).forEach(function (p) {
          var email = String(p.emailAddress || '').toLowerCase();
          if (!want[email] || p.role === 'owner') return;
          try { d('DELETE', DRIVE + '/files/' + id + '/permissions/' + encodeURIComponent(p.id) + qs({ supportsAllDrives: 'true' })); removed.push(email); }
          catch (err) { failed++; Debug.write('warn', 'drive', 'taking a share away failed: ' + (err && err.status), { limit: true }); }
        });
        return { removed: removed, failed: failed };
      }
    };
  }


  // --- Mail: the only email the tool sends (ADR-0005 rule 72), as the tool account ----------------------
  function mail() {
    return {
      send: function (msg) {
        msg = msg || {};
        MailApp.sendEmail({ to: [].concat(msg.to || []).join(','), subject: String(msg.subject || ''), body: String(msg.body || '') });
        return true;
      }
    };
  }

  return { gadmin: gadmin, pdq: pdq, meraki: meraki, iiqUsers: iiqUsers, dell: dell, drive: drive, mail: mail };
})();
