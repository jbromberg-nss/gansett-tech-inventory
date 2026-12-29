// Settings live in Script Properties, so the test copy and the real copy run
// the same code and differ only here:
//   SHEET_ID     the master record's spreadsheet ID
//   SERVICES     "fake" (default) or "real": which GAdmin, PDQ, Meraki and IIQ
//                users implementation the tool talks to (ADR-0003)
//   TOKEN_KEY    the key for person tokens (created on first use)
//   FAKE_DATA_SHEET_ID  test copy only: the fake-data Sheet where the fakes keep
//                their records and state (FakeStore). Unset under node.
//   FIRST_ADMIN  email added as the first admin by setupSheet() when Techs is empty

// Every Script Property is read through here, and an execution reads them ONCE: the first get loads all of them in a single
// getProperties() call (about 25 small values; a property read is a service round trip), and every later get is served from that copy.
// A write goes to the service and into the copy. Nothing else in the app calls PropertiesService, so no caller can bring back a read
// per device (review 3, B1: Plan.gadminTarget read OOD_OU for every Chromebook, 2,000 reads to open the Audit).
// What another execution may have changed is not in the copy: begin() (every execution's first step) drops it, and so does a lock just
// won (Store.withLock, Jobs.locked) and a timed job's loop, which re-read on their next get. Apps Script starts every execution on fresh
// globals anyway; the drop is for node, which keeps one context, and for the code that needs the latest value after waiting for the lock.
var Settings = {
  props_: null,

  all_: function () {
    if (!Settings.props_) Settings.props_ = PropertiesService.getScriptProperties().getProperties() || {};
    return Settings.props_;
  },

  get: function (name) {
    var v = Settings.all_()[name];
    return v === undefined || v === null ? '' : String(v);
  },

  // The names (and values) of every property that starts with prefix, from the same one read.
  withPrefix: function (prefix) {
    var all = Settings.all_(), out = {};
    Object.keys(all).forEach(function (k) { if (k.indexOf(prefix) === 0) out[k] = all[k]; });
    return out;
  },

  set: function (name, value) {
    value = String(value);
    PropertiesService.getScriptProperties().setProperty(name, value);
    if (Settings.props_) Settings.props_[name] = value;
  },

  // The next get reads every property again (one call). Used where the answer must be what is in the service now.
  reload: function () { Settings.props_ = null; },

  // Start of an execution: nothing a previous one read is kept.
  begin: function () { Settings.props_ = null; },

  // Only the exact word "real" selects the real services; anything else is fake.
  servicesMode: function () {
    return Settings.get('SERVICES') === 'real' ? 'real' : 'fake';
  },

  tokenKey: function () {
    var key = Settings.get('TOKEN_KEY');
    if (!key) {
      key = Utilities.getUuid() + Utilities.getUuid();
      Settings.set('TOKEN_KEY', key);
    }
    return key;
  }
};

// Clock in one place, so tests and the preview can move time.
function now_() {
  return new Date();
}

// Today as YYYY-MM-DD in the script's time zone (appsscript.json: America/New_York), the school's day. A date taken from
// toISOString() is the UTC day, which is already tomorrow from 8 pm in New York (7 pm when the clocks are back): every
// "today" the tool compares, writes or puts in a file name comes from here. Not Core's: Core has no clock and no services.
function today_() {
  return Utilities.formatDate(now_(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

// The school's day of a time taken from the Log or another system (an ISO time in UTC): its YYYY-MM-DD in the script's time zone. A day
// cut from the ISO text with slice(0, 10) is the UTC day, which is already tomorrow from 7 pm or 8 pm in New York, so a technician's
// evening action would carry the next day's date. A value that is already a day (YYYY-MM-DD) is returned as it is; '' stays ''.
function localDay_(iso) {
  var t = String(iso == null ? '' : iso);
  if (!t || /^\d{4}-\d\d-\d\d$/.test(t)) return t;
  var d = new Date(t);
  return isNaN(d.getTime()) ? t.slice(0, 10) : Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

// A day (YYYY-MM-DD) n whole calendar days later, or earlier for a negative n.
function addDays_(day, n) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
