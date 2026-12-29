// Fake mail: records every message the tool asks to send, so a test (or a tester in the test copy) can read what would have
// gone out and to whom (T79). Nothing is ever sent. FakeControl.mail() reads the list, FakeControl.clearMail() empties it.

function makeFakeMail_(store) {
  return {
    send: function (msg) {
      msg = msg || {};
      var list = store.get('control', 'mail') || [];
      list.push({ to: [].concat(msg.to || []), subject: String(msg.subject || ''), body: String(msg.body || ''), when: now_().toISOString() });
      store.put('control', 'mail', list);
      return true;
    }
  };
}
