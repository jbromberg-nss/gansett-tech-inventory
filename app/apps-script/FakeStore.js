// FakeStore: where the fake GAdmin, PDQ, Meraki and IIQ users keep their
// records and every change to them, so a patch shows on the next read and a
// failure rule or a played-forward day holds across calls (T11).
//
// Two homes for the same records:
//   memory  under node (tests, preview): seeded from the FIXTURES global, kept
//           for the life of the process (Services.reset() does not lose it).
//   sheet   in the test copy in Google: a separate fake-data Sheet named by the
//           FAKE_DATA_SHEET_ID setting. One tab per collection, one row per
//           record: column A the key, column B the record as JSON. Each
//           execution reads a tab once and writes only the rows it changes.
// The sheet wins when FAKE_DATA_SHEET_ID is set, so node tests exercise it too.

var FAKE_COLLECTIONS_ = {
  // collection: the record field that is its key ('' = the fixture is a map)
  gadminDevices: 'serialNumber',
  gadminUsers: 'primaryEmail',
  gadminOrgUnits: 'orgUnitId',
  usageTruth: '',
  pdqDevices: 'serialNumber',
  merakiClients: '',
  iiqUsers: 'Email',
  driveTables: '',   // file name -> { tab, tabs, rows }: what the stand-in Drive reads out of a Sheet or Excel file of that name (T80)
  control: ''
};

var FAKE_CELL_LIMIT_ = 50000; // Google Sheets' characters per cell

var FAKE_MEMORY_ = null;

var FakeStore = {
  _open: null,

  open: function () {
    var sheetId = Settings.get('FAKE_DATA_SHEET_ID');
    var id = sheetId ? 'sheet:' + sheetId : 'memory';
    if (FakeStore._open && FakeStore._open.id === id) return FakeStore._open;
    if (sheetId) {
      FakeStore._open = fakeSheetStore_(id, SpreadsheetApp.openById(sheetId));
    } else if (typeof FIXTURES !== 'undefined') {
      if (!FAKE_MEMORY_) FAKE_MEMORY_ = fakeSeedMemory_(FIXTURES);
      FakeStore._open = fakeMemoryStore_(id, FAKE_MEMORY_);
    } else {
      throw new Error('Fake data is not loaded: set FAKE_DATA_SHEET_ID to the fake-data Sheet.');
    }
    return FakeStore._open;
  },

  // Drop what this execution has cached (node tests use it to act as a new execution).
  forget: function () { FakeStore._open = null; },

  // Back to the fixtures (memory only; a fake-data Sheet is re-seeded instead).
  reset: function () {
    if (Settings.get('FAKE_DATA_SHEET_ID')) throw new Error('Re-seed the fake-data Sheet to reset it.');
    FAKE_MEMORY_ = null;
    FakeStore._open = null;
  },

  // Writes every collection of `data` (fixture-shaped) into the fake-data
  // Sheet, one setValues per tab, replacing what was there.
  seedSheet: function (sheetId, data) {
    var book = SpreadsheetApp.openById(sheetId);
    Object.keys(FAKE_COLLECTIONS_).forEach(function (coll) {
      var entries = fakeEntries_(coll, data[coll]);
      var sheet = book.getSheetByName(coll) || book.insertSheet(coll);
      var rows = [['key', 'json']].concat(entries.map(function (e) { return [e[0], fakeCellJson_(coll, e[0], e[1])]; }));
      var old = sheet.getLastRow();
      var range = sheet.getRange(1, 1, Math.max(rows.length, old), 2);
      range.setNumberFormat('@');
      while (rows.length < old) rows.push(['', '']);
      range.setValues(rows);
    });
    FakeStore._open = null;
  }
};

// [key, record] pairs of one collection, in fixture order.
function fakeEntries_(coll, src) {
  var keyField = FAKE_COLLECTIONS_[coll];
  if (!src) return [];
  if (keyField) return src.map(function (r) { return [String(r[keyField]), r]; });
  return Object.keys(src).map(function (k) { return [k, src[k]]; });
}

function fakeCellJson_(coll, key, rec) {
  var json = JSON.stringify(rec);
  if (json.length > FAKE_CELL_LIMIT_) throw new Error('FakeStore: ' + coll + ' record ' + key + ' is too big for one cell.');
  return json;
}

function fakeSeedMemory_(data) {
  var mem = {};
  Object.keys(FAKE_COLLECTIONS_).forEach(function (coll) {
    var c = mem[coll] = { order: [], json: {} };
    fakeEntries_(coll, data[coll]).forEach(function (e) {
      if (!(e[0] in c.json)) c.order.push(e[0]);
      c.json[e[0]] = JSON.stringify(e[1]);
    });
  });
  return mem;
}

// The store interface both homes share. Records go in and out as copies.
function fakeStoreApi_(id, kind, load, save) {
  return {
    id: id,
    kind: kind,
    get: function (coll, key) {
      var c = load(coll);
      return (key in c.json) ? JSON.parse(c.json[key]) : null;
    },
    has: function (coll, key) { return String(key) in load(coll).json; },
    keys: function (coll) { return load(coll).order.slice(); },
    all: function (coll) {
      var c = load(coll);
      return c.order.map(function (k) { return JSON.parse(c.json[k]); });
    },
    put: function (coll, key, rec) {
      var one = {};
      one[key] = rec;
      save(coll, one);
    },
    putMany: function (coll, recs) { save(coll, recs); }
  };
}

function fakeMemoryStore_(id, mem) {
  function load(coll) {
    if (!mem[coll]) throw new Error('FakeStore: no collection ' + coll);
    return mem[coll];
  }
  function save(coll, recs) {
    var c = load(coll);
    Object.keys(recs).forEach(function (k) {
      var json = fakeCellJson_(coll, k, recs[k]);
      if (!(k in c.json)) c.order.push(k);
      c.json[k] = json;
    });
  }
  return fakeStoreApi_(id, 'memory', load, save);
}

function fakeSheetStore_(id, book) {
  var cache = {};
  function sheetOf(coll) {
    if (!(coll in FAKE_COLLECTIONS_)) throw new Error('FakeStore: no collection ' + coll);
    var sheet = book.getSheetByName(coll);
    if (!sheet) throw new Error('FakeStore: the fake-data Sheet has no ' + coll + ' tab; seed it first.');
    return sheet;
  }
  function load(coll) {
    if (cache[coll]) return cache[coll];
    var values = sheetOf(coll).getDataRange().getValues();
    var c = { order: [], json: {}, row: {}, last: values.length };
    for (var i = 1; i < values.length; i++) {
      var k = String(values[i][0]);
      if (!k) continue;
      c.order.push(k);
      c.json[k] = String(values[i][1]);
      c.row[k] = i + 1;
    }
    cache[coll] = c;
    return c;
  }
  function save(coll, recs) {
    var c = load(coll);
    var sheet = sheetOf(coll);
    var keys = Object.keys(recs);
    keys.forEach(function (k) {
      c.json[k] = fakeCellJson_(coll, k, recs[k]);
      if (!c.row[k]) { c.order.push(k); c.row[k] = ++c.last; }
    });
    if (keys.length > 20) {
      // Many rows: rewrite the tab body in one call.
      var body = c.order.map(function (k) { return [k, c.json[k]]; });
      var r = sheet.getRange(2, 1, body.length, 2);
      r.setNumberFormat('@');
      r.setValues(body);
      c.order.forEach(function (k, i) { c.row[k] = i + 2; });
      c.last = body.length + 1;
    } else {
      keys.forEach(function (k) {
        var r = sheet.getRange(c.row[k], 1, 1, 2);
        r.setNumberFormat('@');
        r.setValues([[k, c.json[k]]]);
      });
    }
  }
  return fakeStoreApi_(id, 'sheet', load, save);
}
