// Management → Models (T09 rounds 19 and 24, T14): every model in the record
// with its device count, kind and auto update end (AUE).
//
// - ChromeOS (Chromebooks, Chromeboxes): the AUE comes from the nightly Google
//   Admin copy (autoUpdateThrough), the most common date among the model's
//   devices.
// - A ChromeOS model Google gives no date for (ChromeOS Flex on a Latitude, for
//   example) gets a month typed once by an admin. Google's Flex list gives a
//   year; support ends Dec 31 of it, so type 12 of that year. Until then Audit
//   shows "<model> has no auto update date".
// - Windows and everything else: "Not ChromeOS: no auto update date".
//
// Typed months are one Script Property, MODEL_AUE (JSON { model: "YYYY-MM" }).
// Each saved change is a Log line (system Setting), so it has no Undo button.
var Models = {
  MONTH_RE: /^(20[1-4]\d)-(0[1-9]|1[0-2])$/,

  typed: function () {
    try { var o = JSON.parse(Settings.get('MODEL_AUE') || '{}'); return o && typeof o === 'object' ? o : {}; }
    catch (e) { return {}; }
  },

  // "2028-12" -> "2028-12-31"
  monthEnd: function (m) {
    var y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
    return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  },

  // The device's model as the tool shows it: the record's, else Google Admin's, else PDQ's.
  nameOf: function (d, c, p) { return String(d.model || (c && c.model) || (p && p.model) || '').trim(); },

  list: function () {
    var g = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    var w = Views.byKey(Store.read('PDQ_Copy'), 'serial');
    var typed = Models.typed();
    var by = {};
    Store.read('Devices').forEach(function (d) {
      var c = g[d.serial], p = w[d.serial];
      var name = Models.nameOf(d, c, p);
      if (!name) return;
      var m = by[name] = by[name] || { model: name, devices: 0, kind: '', aue: '', month: '', source: '', serials: [], dates: {} };
      m.devices++;
      m.serials.push(d.serial);
      if (c) {
        m.kind = 'ChromeOS';
        if (c.autoUpdate) m.dates[c.autoUpdate] = (m.dates[c.autoUpdate] || 0) + 1;
      } else if (p && m.kind !== 'ChromeOS') m.kind = 'Windows';
    });
    return Object.keys(by).sort().map(function (k) {
      var m = by[k];
      var dates = Object.keys(m.dates).sort(function (a, b) { return m.dates[b] - m.dates[a] || (a < b ? 1 : -1); });
      if (!m.kind) m.kind = 'Other';
      if (m.kind !== 'ChromeOS') m.source = 'Not ChromeOS: no auto update date';
      else if (dates.length) { m.aue = dates[0]; m.source = 'Google Admin' + (dates.length > 1 ? ' (most of its devices)' : ''); }
      else if (Models.MONTH_RE.test(typed[k] || '')) { m.month = typed[k]; m.aue = Models.monthEnd(typed[k]); m.source = 'Typed in'; }
      else m.source = 'Missing';
      delete m.dates;
      return m;
    });
  },

  // For Audit: model -> AUE date, for ChromeOS models whose devices have no Google date.
  typedEnds: function () {
    var out = {}, typed = Models.typed();
    Object.keys(typed).forEach(function (k) { if (Models.MONTH_RE.test(typed[k])) out[k] = Models.monthEnd(typed[k]); });
    return out;
  },

  // changes: { model: "YYYY-MM" or "" to clear }. Only models in the list.
  save: function (tech, changes) {
    changes = changes || {};
    var known = {};
    Models.list().forEach(function (m) { known[m.model] = m; });
    var typed = Models.typed();
    var done = [];
    Object.keys(changes).forEach(function (k) {
      var v = String(changes[k] || '').trim();
      if (!known[k]) throw Debug.userError('One of the models is not in the record.');
      if (v && !Models.MONTH_RE.test(v)) throw Debug.userError('The auto update end is a month like 2028-12.');
      if (known[k].kind !== 'ChromeOS') throw Debug.userError(k + ' is not ChromeOS, so it has no auto update date.');
      if ((typed[k] || '') === v) return;
      done.push({ model: k, old: typed[k] || '', 'new': v });
      if (v) typed[k] = v; else delete typed[k];
    });
    if (!done.length) return { ok: true, message: 'Nothing changed.', models: Models.list() };
    var tx = Store.tx(tech.email, 'Models');
    done.forEach(function (c) { tx.log({ system: 'Setting', field: 'auto update end', old: c.model + ': ' + (c.old || 'none'), 'new': c.model + ': ' + (c['new'] || 'none') }); });
    Store.withLock(function () { Store.commit(tx); Settings.set('MODEL_AUE', JSON.stringify(typed)); }); // Log row first (Views.setExports says why)
    return { ok: true, message: 'Saved ' + done.length + ' auto update date' + (done.length === 1 ? '' : 's') + '.', models: Models.list() };
  },

  // Management → Exports: the Models table.
  table: function () {
    return {
      header: ['Model', 'Devices', 'Kind', 'Auto_Update_End', 'Source'],
      rows: Models.list().map(function (m) { return [m.model, String(m.devices), m.kind, m.aue, m.source]; })
    };
  }
};
