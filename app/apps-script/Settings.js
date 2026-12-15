// Settings live in Script Properties, so the test copy and the real copy run
// the same code and differ only here:
//   SHEET_ID     the master record's spreadsheet ID
//   SERVICES     "fake" (default) or "real": which GAdmin, PDQ, Meraki and IIQ
//                users implementation the tool talks to (ADR-0003)
//   TOKEN_KEY    the key for person tokens (created on first use)
//   FAKE_DATA_SHEET_ID  test copy only: the fake-data Sheet where the fakes keep
//                their records and state (FakeStore). Unset under node.
//   FIRST_ADMIN  email added as the first admin by setupSheet() when Techs is empty

var Settings = {
  get: function (name) {
    return PropertiesService.getScriptProperties().getProperty(name) || '';
  },

  set: function (name, value) {
    PropertiesService.getScriptProperties().setProperty(name, String(value));
  },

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
