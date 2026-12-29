// Fake Dell warranty API (T36): answers in the shape of Dell's asset
// entitlements (v5) for the fixtures' Dell devices; anything else comes back
// invalid, as Dell answers for a tag it does not know. Dates are made up from
// the serial: shipped in August of 2022-2025 with a 3-year base warranty;
// about 1 in 20 also has a 1-year extension, so a check changes a few.
function makeFakeDell_(store) {
  var models = {};
  store.all('gadminDevices').forEach(function (d) { models[String(d.serialNumber).toUpperCase()] = d.model || ''; });
  store.all('pdqDevices').forEach(function (d) { models[String(d.serialNumber).toUpperCase()] = d.model || ''; });
  function hash(s) { var h = 7; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 100003; return h; }
  return {
    getWarranties: function (tags) {
      if (tags.length > 100) throw Services.error('Dell', 400, 'tooMany', 'at most 100 service tags a call.');
      var rule = fakeCheck_(store, 'dell', 'getWarranties');
      return fakeShrink_(rule, tags).map(function (t) {
        var tag = String(t).toUpperCase();
        if (!Warranty.isDell(models[tag])) return { serviceTag: tag, invalid: true, entitlements: [] };
        var h = hash(tag), year = 2022 + (h % 4), ship = year + '-08-15';
        var ents = [{ itemNumber: '1', startDate: ship + 'T00:00:00Z', endDate: (year + 3) + '-08-14T23:59:59Z', entitlementType: 'INITIAL',
          serviceLevelCode: 'ND', serviceLevelDescription: 'Basic Hardware Service' }];
        if (h % 20 === 0) ents.push({ itemNumber: '2', startDate: (year + 3) + '-08-15T00:00:00Z', endDate: (year + 4) + '-08-14T23:59:59Z',
          entitlementType: 'EXTENDED', serviceLevelCode: 'PS', serviceLevelDescription: 'ProSupport' });
        return { serviceTag: tag, invalid: false, shipDate: ship + 'T00:00:00Z', productLineDescription: models[tag], entitlements: ents };
      });
    }
  };
}
