// Build: which version of the page a technician has open (review 2, page M6).
//
// A tab left open across a new deployment keeps calling server functions whose arguments, or whose answers, may have changed. The page
// carries the id of the build that served it (BOOT.build) and asks serverBuild now and then; when the server's id is another one, the page
// says "A new version is out. Reload the page." once, with a Reload button, and never reloads by itself.
//
// The id is a hash of the page's own text (Index.html) made when it is asked for, so nobody has to remember to change it: a new
// deployment that changes the page changes the id, one that does not touch the page keeps it (the page and the server's page API move
// together, since the page is the API's only caller). It is not stored anywhere (a stored id could outlive the deployment it names), and
// it costs a few milliseconds. When the text cannot be read the id is '' and no page is ever told it is old.

var Build = {
  // 16 hex digits: FNV-1a, 32 bits, run with two different starting values over the text. To tell two builds apart, not for security.
  hash_: function (text) {
    var a = 0x811c9dc5, b = 0x2f1b6c93;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b ^ c, 16777619);
    }
    function hex(n) { return ('00000000' + (n >>> 0).toString(16)).slice(-8); }
    return hex(a) + hex(b);
  },

  // The id of the code serving the page now, or '' when it cannot be told.
  id: function () {
    try {
      var text = String(HtmlService.createHtmlOutputFromFile('Index').getContent() || '');
      return text ? Build.hash_(text) : '';
    } catch (e) {
      return '';
    }
  },

  // What the page asked: does the page's build match this one? A page with no build, or a server that cannot tell, is never "old".
  check: function (seen) {
    var now = Build.id();
    return { build: now, current: !now || !seen || String(seen) === now };
  }
};
