// Dell warranty lookup (T36, research/dell-warranty-api.md): "Check at Dell"
// on a device page, "Check all warranties now" on Management → Status, and a
// weekly run (Sundays 3 a.m.). Dell devices only, 100 service tags a call.
// The date kept is the latest end date across all of a device's entitlements
// (Dell gives no rule). A changed date is one logged, undoable change, like
// typing it in.
var Warranty = {
  isDell: function (model) {
    return /\bdell\b|latitude|optiplex|precision|vostro|xps|chromebook 3\d{3}/i.test(String(model || ''));
  },

  latest: function (asset) {
    var best = null;
    (asset.entitlements || []).forEach(function (e) {
      var end = String(e.endDate || '').slice(0, 10);
      if (/^\d{4}-\d\d-\d\d$/.test(end) && (!best || end > best.end)) best = { end: end, level: e.serviceLevelDescription || '' };
    });
    return best;
  },

  // serials: null for every Dell device in the record.
  check: function (tech, serials) {
    var devices = Store.read('Devices');
    var models = {};
    Store.read('GAdmin_Copy').forEach(function (c) { models[c.serial] = c.model; });
    Store.read('PDQ_Copy').forEach(function (c) { models[c.serial] = models[c.serial] || c.model; });
    var want = serials ? serials.map(Actions.serial) : null;
    var pick = devices.filter(function (d) { return !want || want.indexOf(d.serial) >= 0; });
    var dell = pick.filter(function (d) { return Warranty.isDell(d.model || models[d.serial]); });
    if (want && !dell.length) return { ok: false, notDell: true, message: 'Not a Dell: there is nothing to check.' };
    var found = {};
    for (var i = 0; i < dell.length; i += 100) {
      Services.dell().getWarranties(dell.slice(i, i + 100).map(function (d) { return d.serial; })).forEach(function (a) {
        var best = !a.invalid && Warranty.latest(a);
        if (best) found[String(a.serviceTag).toUpperCase()] = best;
      });
    }
    // Rule 6: a device with no school or role (an edit made in the Sheet by hand) keeps its date: one such row would refuse the whole run.
    var skipped = [];
    var differ = Object.keys(found).filter(function (s) {
      var d = dell.filter(function (x) { return x.serial === s; })[0];
      if (!d || d.warrantyEnd === found[s].end) return false;
      var faults = Plan.deviceFaults(d, Core.SCHOOLS);
      if (faults.length) { skipped.push({ tab: 'Devices', serial: s, faults: faults }); return false; }
      return true;
    });
    var summary = dell.length + ' Dell device' + (dell.length === 1 ? '' : 's') + ' checked; ' + differ.length + ' date' + (differ.length === 1 ? '' : 's') + ' changed.' +
      (skipped.length ? ' Left alone, with no school or role to pick first: ' + skipped.slice(0, 5).map(function (x) { return x.serial; }).join(', ') + (skipped.length > 5 ? ' and ' + (skipped.length - 5) + ' more' : '') + '.' : '');
    if (want && skipped.length && !differ.length) return Actions.incompleteRefusal_(Actions.context(), skipped); // a single device asked for: say why nothing was saved
    if (!differ.length) return { ok: true, checked: dell.length, changed: 0, message: want ? 'Dell says ' + (found[dell[0].serial] ? found[dell[0].serial].end + ' (' + found[dell[0].serial].level + '), as the record does.' : 'nothing about it.') : summary };
    var res = Actions.run(tech, 'Warranty from Dell', null, function (ctx) {
      return differ.filter(function (s) { return ctx.bySerial[s]; }).map(function (s) {
        var d = ctx.bySerial[s];
        return { before: d, after: Object.assign(Actions.copy(d), { warrantyEnd: found[s].end }) };
      });
    });
    res.checked = dell.length;
    res.changed = differ.length;
    if (res.ok) res.message = want ? 'Dell says ' + found[dell[0].serial].end + ' (' + found[dell[0].serial].level + '). Saved.' : summary;
    return res;
  }
};
