// Prefs: each technician's own page settings (T51; ADR-0005 rules 33 and 36).
//
// The Tech_Prefs tab holds one row per technician and setting: Email, Key, Value (JSON), Updated. The page reads a
// technician's settings once, when it opens (doGet puts them in BOOT.prefs), and writes the ones that changed a moment
// after each change (savePrefs). The settings are:
//   school     the school picked in the school box
//   group      Search's device group
//   search     the last Search text
//   colorder   column order per table: { tableId: [column keys] }
//   sort       the sort per table: { tableId: [{ k, dir }] }
//   filters    the column filters per table: { tableId: { ex: { column: [excluded values] }, txt: { column: text } } }
// What each value looks like is the page's business; the server keeps the JSON as text and checks only the key and the size.
//
// A setting belongs to the signed-in technician: savePrefs takes no email, so nobody can write another technician's row.
// A setting is not a change to the record, so it is not in the Log. It is not exported (Management → Exports does not list
// it, and an AI-safe file has no way to carry it), and an archive copies it with every other tab. Hidden Audit findings are
// not settings: a hide is the team's and lives in Audit_Hidden (rule 36).
var Prefs = {
  KEYS: ['school', 'group', 'search', 'colorder', 'sort', 'filters'],

  // The longest JSON text kept in one cell (a Sheets cell holds 50,000 characters).
  MAX_CHARS: 40000,

  /**
   * @param {string} email
   * @return {Object<string, *>} the technician's saved settings, each value as it was saved. Empty when there are none, when the
   *   tab is missing (a copy set up before T51: the page still opens), or when a value is unreadable (that one is left out).
   */
  load: function (email) {
    var mine = String(email || '').trim().toLowerCase(), out = {};
    var rows;
    try { rows = Store.read('Tech_Prefs'); } catch (e) { return out; }
    rows.forEach(function (r) {
      if (String(r.email).trim().toLowerCase() !== mine || Prefs.KEYS.indexOf(r.key) < 0) return;
      try { out[r.key] = JSON.parse(r.value); } catch (e) { /* an unreadable value is ignored: the page falls back to its default */ }
    });
    return out;
  },

  /**
   * Saves the settings that changed for the signed-in technician, in one write. A null removes a setting. Unknown keys are
   * ignored; a setting too big for a cell is skipped and named in the answer. Writes nothing for a value already saved.
   * @param {{email: string}} tech the signed-in technician (from the gate)
   * @param {Object<string, *>} changes setting -> new value
   * @return {{saved: string[], skipped: string[]}}
   */
  save: function (tech, changes) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw Debug.userError('Nothing to save.');
    var email = String(tech.email).trim().toLowerCase();
    var out = { saved: [], skipped: [] };
    /** @type {Object<string, ?string>} setting -> JSON text, or null to remove */
    var want = {};
    Prefs.KEYS.forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(changes, k) || changes[k] === undefined) return;
      if (changes[k] === null) { want[k] = null; return; }
      var text;
      try { text = JSON.stringify(changes[k]); } catch (e) { text = undefined; }
      if (typeof text !== 'string' || text.length > Prefs.MAX_CHARS) out.skipped.push(k); else want[k] = text;
    });
    if (!Object.keys(want).length) return out;
    Store.withLock(function () {
      var mine = {};
      Store.read('Tech_Prefs').forEach(function (r) { if (String(r.email).trim().toLowerCase() === email) mine[r.key] = r; });
      var stamp = now_().toISOString();
      var change = { updates: [], deletes: [], appends: [] };
      Object.keys(want).forEach(function (k) {
        var row = mine[k], text = want[k];
        if (text === null) {
          if (row) { change.deletes.push({ tab: 'Tech_Prefs', row: row._row }); out.saved.push(k); }
          return;
        }
        if (row && row.value === text) return;
        var record = { email: email, key: k, value: text, updated: stamp };
        if (row) change.updates.push({ tab: 'Tech_Prefs', row: row._row, record: record });
        else change.appends.push({ tab: 'Tech_Prefs', record: record });
        out.saved.push(k);
      });
      Store.commit(change);
    });
    return out;
  }
};
