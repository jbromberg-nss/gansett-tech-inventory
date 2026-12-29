// Clicks through the real page in a browser and writes what happened into
// <pre id="selftest">. The preview server adds it only for /?selftest=1; it is
// never part of the Apps Script page. Run:
//   chrome --headless=new --virtual-time-budget=120000 --dump-dom "http://localhost:8787/?selftest=1"
(function () {
  'use strict';
  var out = [];
  var errors = [];
  var T0 = Date.now();
  window.addEventListener('error', function (e) { errors.push(String(e.message)); });
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function waitFor(what, fn, ms) {
    var until = Date.now() + (ms || 8000);
    return new Promise(function (resolve, reject) {
      (function poll() {
        var v;
        try { v = fn(); } catch (e) { v = null; }
        if (v) return resolve(v);
        if (Date.now() > until) return reject(new Error('timed out waiting for ' + what));
        setTimeout(poll, 100);
      })();
    });
  }
  function type(el, text) { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }
  function key(el, k) { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }
  function toasts() { return $$('.toast').map(function (t) { return t.textContent; }).join(' | '); }
  function dd(label) {
    var dt = $$('dt').filter(function (x) { return x.textContent === label; })[0];
    return dt ? dt.nextElementSibling.textContent : null;
  }
  function step(name, fn) {
    var run = function () {
      return Promise.resolve().then(fn).then(function (note) { out.push('PASS ' + name + (note ? ' (' + note + ')' : '')); },
        function (e) { out.push('FAIL ' + name + ': ' + e.message + ' [toasts: ' + toasts() + ']'); });
    };
    run.stepName = name;
    return run;
  }
  function check(ok, msg) { if (!ok) throw new Error(msg); }
  function btnCount(b) { return Number(b.querySelector('.cnt').textContent); }
  function selected() { var m = /^(\d+) devices? selected/.exec(($('#bcount') || {}).textContent || ''); return m ? Number(m[1]) : 0; }
  // Column tables (T50, T52): the funnel's "Contains…" box typed into, how many funnels are lit on a table, a column dragged in front of another.
  function funnelText(id, col, text) {
    $('table[data-gt-id=' + id + '] [data-gf=' + col + ']').click();
    return waitFor('filter box', function () { return $('table[data-gt-id=' + id + '] [data-gtxt]'); }).then(function (box) {
      type(box, text);
      key(document.body, 'Escape'); // closes the box; the filter stays
      return waitFor('filter on', function () { return $('table[data-gt-id=' + id + '] [data-gf=' + col + '].on') && !$('table[data-gt-id=' + id + '] [data-gpop]'); });
    });
  }
  function filtersOn(id) { return $$('table[data-gt-id=' + id + '] .gf.on').length; }
  function headerOrder(id) { return $$('table[data-gt-id=' + id + '] th[data-gk]').map(function (t) { return t.getAttribute('data-gk'); }).join(','); }
  function dragColumn(id, from, to) {
    var t = $('table[data-gt-id=' + id + ']'), dt = new DataTransfer();
    var th = t.querySelector('th[data-gk=' + to + ']'), r = th.getBoundingClientRect();
    t.querySelector('[data-gg=' + from + ']').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    var at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 2, clientY: r.top + 2 };
    th.dispatchEvent(new DragEvent('dragover', at));
    th.dispatchEvent(new DragEvent('drop', at));
  }
  // Technician settings (T51). What the server would put in the page for a technician (BOOT.prefs), read the way a new
  // browser would: the preview signs in as whoever asks (?as=), so every use ends by asking as the admin again.
  var ADMIN = 'sdomenicali@nssk12.org', OTHER = 'astella@nssk12.org';
  function bootAs(email) {
    return fetch('/?as=' + encodeURIComponent(email)).then(function (r) { return r.text(); }).then(function (html) { return JSON.parse(/var BOOT = (.*?);<\/script>/.exec(html)[1]); });
  }
  // The page as a second browser would open it for that technician: a frame of the preview, drawn and read.
  function frameAs(email, ready) {
    var f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:0;top:0;width:1300px;height:900px;opacity:0;pointer-events:none';
    f.src = '/?as=' + encodeURIComponent(email);
    document.body.appendChild(f);
    return waitFor('the page in a frame', function () { return f.contentDocument && f.contentDocument.getElementById('q') && ready(f.contentDocument) ? f : null; }, 20000);
  }
  // Makes the page's calls to some server functions arrive late, as a slow server would (T52): each named call goes
  // out at once, its answer reaches the page ms later. rewrite maps a first argument to another one, so a made-up serial
  // can be answered with a real device's page. Returns { done(): answers delivered so far, started(): calls sent, restore() }.
  function slowCalls(names, ms, rewrite) {
    var real = window.google.script.run, sent = 0, delivered = 0;
    window.google.script.run = (function make(ok, fail) {
      return new Proxy({}, { get: function (_, name) {
        if (name === 'withSuccessHandler') return function (f) { return make(f, fail); };
        if (name === 'withFailureHandler') return function (f) { return make(ok, f); };
        return function () {
          var args = Array.prototype.slice.call(arguments), r = real;
          if (names.indexOf(name) >= 0) {
            sent++;
            if (rewrite && rewrite[args[0]]) args[0] = rewrite[args[0]];
            r = r.withSuccessHandler(function (v) { setTimeout(function () { delivered++; if (ok) ok(v); }, ms); })
              .withFailureHandler(function (e) { setTimeout(function () { delivered++; if (fail) fail(e); }, ms); });
          } else {
            if (ok) r = r.withSuccessHandler(ok);
            if (fail) r = r.withFailureHandler(fail);
          }
          r[name].apply(r, args);
        };
      } });
    })(null, null);
    return { done: function () { return delivered; }, started: function () { return sent; }, restore: function () { window.google.script.run = real; } };
  }
  // Makes one part of a bulk action fail, as an outage would: the page's own call to runBulk
  // for run n throws. Returns the function that puts google.script.run back.
  function breakRunBulkPart(n) {
    var real = window.google.script.run;
    window.google.script.run = (function make(ok, fail) {
      return new Proxy({}, { get: function (_, name) {
        if (name === 'withSuccessHandler') return function (f) { return make(f, fail); };
        if (name === 'withFailureHandler') return function (f) { return make(ok, f); };
        return function () {
          var args = arguments;
          if (name === 'runBulk' && args[3] && args[3].part === n) { setTimeout(function () { fail(new Error('Simulated outage')); }, 0); return; }
          var r = real;
          if (ok) r = r.withSuccessHandler(ok);
          if (fail) r = r.withFailureHandler(fail);
          r[name].apply(r, args);
        };
      } });
    })(null, null);
    return function () { window.google.script.run = real; };
  }

  var steps = [
    step('search list loads', function () {
      return waitFor('rows', function () { return $$('#results tbody tr').length; }).then(function (n) { return n + ' rows'; });
    }),
    step('Search marks: once the Audit has loaded, rows carry small squares in the Audit\'s own colours; hover names the finding; school-wide lists mark nothing', function () {
      var sel = $('#school');
      if (sel && sel.value !== 'NPS') { sel.value = 'NPS'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; }).then(function () {
        return waitFor('marks', function () { return $$('#results .lvl.mk').length; }, 20000);
      }).then(function () {
        var all = $$('#results .lvl.mk');
        ['fix', 'check', 'info'].forEach(function (l) { check($$('#results .lvl-' + l + '.mk').length, 'no ' + l + ' mark on any row'); });
        check(!all.some(function (m) { return /^Annotated fields never written/.test(m.title); }), 'a school-wide list marked a row');
        var bg = function (l) { return getComputedStyle($('#results .lvl-' + l + '.mk')).backgroundColor; };
        check(bg('fix') !== bg('check') && bg('check') !== bg('info') && bg('fix') !== bg('info'), 'two levels share a colour: ' + [bg('fix'), bg('check'), bg('info')].join(' '));
        var rows = $$('#results tbody tr').filter(function (r) { return r.querySelector('.lvl.mk'); }).length;
        type($('#q'), 'FXHRBRU');
        var mk = $$('#results tbody tr .lvl.mk');
        check($$('#results tbody tr').length === 1 && mk.length === 1, 'FXHRBRU: expected one row with one mark, got ' + $$('#results tbody tr').length + ' rows, ' + mk.length + ' marks');
        check(mk[0].classList.contains('lvl-fix') && mk[0].textContent === 'OU', 'wrong glyph or colour: ' + mk[0].className + ' ' + mk[0].textContent);
        check(/^Wrong OU for its class year or role: FXHRBRU is in the wrong OU for .+\. \(click to see it in the Audit\)$/.test(mk[0].title), 'tooltip: ' + mk[0].title);
        type($('#q'), 'FX8JMV8');
        var two = $$('#results tbody tr .lvl.mk').map(function (m) { return m.textContent + ':' + m.className.replace(/.*lvl-(\w+).*/, '$1'); });
        check(two.join(' ') === 'SW:check Aa:check', 'FX8JMV8 marks: ' + two.join(' '));
        type($('#q'), '');
        return all.length + ' marks on ' + rows + ' rows; FXHRBRU: OU fix; FX8JMV8: ' + two.join(', ');
      });
    }),
    step('Search marks: clicking one opens the Audit searched for that device, and nothing else', function () {
      type($('#q'), 'FX8JMV8');
      var mk = $('#results tbody tr .lvl.mk');
      check(mk, 'no mark on FX8JMV8');
      mk.click();
      return waitFor('the Audit on that device', function () { return $('#auditq') && $('#auditq').value === 'FX8JMV8' && $$('main tbody tr').length && $('main tbody .lvl'); }).then(function () {
        check(!$('[data-a=unassign]'), 'the click also opened the device page');
        var rows = $$('main tbody tr');
        check(rows.length === 2 && rows.every(function (r) { return r.textContent.indexOf('FX8JMV8') >= 0; }), 'expected the 2 findings of FX8JMV8, got ' + rows.length);
        type($('#auditq'), '');
        $('[data-tab=search]').click();
        return waitFor('Search again', function () { return $('#q') && $('#q').value === 'FX8JMV8' && $$('#results tbody tr').length; });
      }).then(function () {
        type($('#q'), '');
        return waitFor('the whole list', function () { return $$('#results tbody tr').length > 50; });
      }).then(function () { return 'Audit filtered to FX8JMV8: 2 findings'; });
    }),
    step('NPS list, type a name, Enter opens the device', function () {
      var sel = $('#school');
      if (sel && sel.value !== 'NPS') { sel.value = 'NPS'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; }).then(function () {
        type($('#q'), 'albon');
        check($$('#results tbody tr').length === 1, 'expected 1 row, got ' + $$('#results tbody tr').length);
        check($('.person-chip'), 'no user chip');
        key($('#q'), 'Enter');
        return waitFor('device page', function () { return $('[data-a=unassign]'); });
      });
    }),
    step('Unassign waits 10 s with "Click to undo", then saves', function () {
      $('[data-a=unassign]').click();
      return wait(50).then(function () {
        check($('.btn.pending'), 'no pending fill');
        check(/Click to undo/.test($('.btn.pending').textContent), 'no undo text');
        return wait(10500);
      }).then(function () {
        return waitFor('role Spare', function () { return dd('Device role') === 'Spare'; }, 10000);
      }).then(function () { return toasts(); });
    }),
    step('Undo from the device Log puts the user back', function () {
      return waitFor('undo button', function () { return $('[data-undo]'); }).then(function (b) {
        b.click();
        return waitFor('undo preview', function () { return $('.modal #ok'); });
      }).then(function (ok) {
        check(/Undo Unassign/.test($('.modal h2').textContent), 'preview title: ' + $('.modal h2').textContent);
        ok.click();
        return waitFor('role Assigned', function () { return dd('Device role') === 'Assigned'; }, 10000);
      });
    }),
    step('A second click during the 10 s cancels: nothing written', function () {
      var before = $$('.logrow').length;
      $('[data-a=unassign]').click();
      return wait(50).then(function () {
        $('.btn.pending').click();
        check(/Cancelled/.test(toasts()), 'no Cancelled toast');
        return wait(11000);
      }).then(function () {
        check(dd('Device role') === 'Assigned', 'role changed to ' + dd('Device role'));
        check($$('.logrow').length === before, 'Log grew');
      });
    }),
    step('Reassign picker: Enter picks the top match', function () {
      $('[data-a=assign]').click();
      return waitFor('picker', function () { return $('#pq'); }).then(function (box) {
        type(box, 'gasly');
        var first = $('.pick.hi');
        check(first, 'no highlighted pick');
        var who = first.querySelector('b').textContent;
        key(box, 'Enter');
        keepOthersSoon();
        return wait(10500).then(function () {
          return waitFor('new user', function () { return dd('Assigned user') === who; }, 10000);
        }).then(function () { return who; });
      });
    }),
    step('Change role to a numbered role with a number another device holds says so before any wait: no countdown starts and nothing is written (rule 91)', function () {
      var role = dd('Device role');
      $$('.toast').forEach(function (t) { t.parentNode.removeChild(t); });
      $('[data-a=role]').click();
      return waitFor('role picker', function () { return $('#pq'); }).then(function (box) {
        type(box, 'library');
        key(box, 'Enter');
        return waitFor('number box', function () { return $('.modal #nb'); });
      }).then(function (nb) {
        nb.value = '1'; // L1: held by an NPS library loaner
        $('.modal #ok').click();
        return waitFor('the refusal, within a few seconds', function () { return /belongs to FXW6W40/.test(toasts()) && toasts(); }, 4000);
      }).then(function () {
        check(!$('.btn.pending'), 'a countdown started for a change that cannot be made');
        check(dd('Device role') === role, 'the role changed: ' + dd('Device role'));
        return 'L1 is held by FXW6W40: said at once, no wait, nothing written';
      });
    }),
    step('Number on a role change: Role… → Library Loaner gets L-number', function () {
      $('[data-a=role]').click();
      return waitFor('role picker', function () { return $('#pq'); }).then(function (box) {
        type(box, 'library');
        key(box, 'Enter');
        // rule 55: a numbered role asks for its number; an empty box takes the next free one
        return waitFor('number box', function () { return $('.modal #nb'); }).then(function () {
          $('.modal #ok').click();
          return wait(10500);
        }).then(function () { return waitFor('number', function () { return /^L\d+/.test(dd('Loaner/station no.') || ''); }, 10000); });
      }).then(function () { return dd('Loaner/station no.'); });
    }),
    step('Edit room saves at once', function () {
      $('[data-edit=room]').click();
      return waitFor('room box', function () { return $('#ev'); }).then(function (box) {
        box.value = '214';
        $('.modal #ok').click();
        return waitFor('room 214', function () { return /^214/.test(dd('Room') || ''); });
      });
    }),
    step('Assign on a loaner asks "make it a personal device" at once (before any wait) and names the number it frees; Cancel writes nothing and starts no wait (rules 55, 91)', function () {
      var role = dd('Device role'), number = dd('Loaner/station no.');
      check(/loaner/i.test(role) && /^L\d+/.test(number || ''), 'the device is not a numbered loaner: ' + role + ' ' + number);
      $('[data-a=assign]').click();
      return waitFor('picker', function () { return $('#pq'); }).then(function (box) {
        type(box, 'gasly');
        key(box, 'Enter');
        keepOthersSoon();
        return waitFor('personal question', function () { var m = $('.modal'); return m && /personal device/.test(m.textContent) && m.querySelector('#no'); }, 5000);
      }).then(function (no) {
        check(new RegExp('frees ' + number).test($('.modal').textContent), 'the question does not name the number it frees: ' + $('.modal').textContent);
        check(!$('.btn.pending'), 'a wait was already running while the question was open');
        no.click();
        return waitFor('nothing written', function () { return !$('.modal') && dd('Device role') === role && dd('Loaner/station no.') === number; }, 10000);
      }).then(function () {
        check(!$('.btn.pending') && /Nothing was written/.test(toasts()), 'Cancel started a wait or said nothing: ' + toasts());
        return 'asked about ' + number + ', then cancelled';
      });
    }),
    step('Deleted devices: Delete… on a device with an owner, then Search finds it in a Deleted group (serial part, owner name, reason, model, number); Enter opens it; its page has no user, room or Edit buttons and says "Last assigned to"; Undelete brings it back as a bare spare (T47, T49)', function () {
      var home = $('.serial-big').textContent, serial = 'FXEL9AE', owner, model, number;
      var noteText = function () { return $$('.banner').map(function (x) { return x.textContent; }).join(' '); };
      $('[data-back]').click();
      return waitFor('search box', function () { return $('#q'); }).then(function (q) {
        type(q, serial);
        key(q, 'Enter');
        return waitFor('that device page', function () { return $('[data-a=delete]') && $('.serial-big').textContent === serial; });
      }).then(function () {
        owner = dd('Assigned user') || ''; model = (($('#devModel') || {}).textContent || '').trim(); number = dd('Loaner/station no.') || '';
        check(owner && !/Nobody/.test(owner), 'the device has no owner to look for: ' + owner);
        $('[data-a=delete]').click();
        return waitFor('delete box', function () { return $('.modal #why'); });
      }).then(function (box) {
        box.value = 'left on the bus';
        $('.modal #ok').click();
        return wait(10800).then(function () { return waitFor('deleted note', function () { return /Deleted .* \(lost: left on the bus\)/.test(noteText()) && $('[data-a=undelete]'); }, 10000); });
      }).then(function () {
        check(/ by [A-Z]/.test(noteText()), 'who deleted it is not shown: ' + noteText());
        check($('#lastKnown') && /^Last known when it was deleted: Google Admin: OU /.test($('#lastKnown').textContent), 'no last-known text: ' + (($('#lastKnown') || {}).textContent || ''));
        // T49: no user, room or number of its own; "Last assigned to" from history; nothing to edit
        var who = ($('.va-person') || {}).textContent || '';
        check(/^Last assigned to /.test(who) && who.indexOf(owner.split(' ')[0]) >= 0, 'the head does not say who it was last assigned to: ' + who);
        check(/Nobody/.test(dd('Assigned user') || ''), 'a deleted device still shows a user: ' + dd('Assigned user'));
        check(!$('[data-edit]') && !$('[data-dell]'), 'a deleted device page still has Edit buttons or Check at Dell');
        check(!$('[data-a=assign]') && !$('[data-a=number]') && !$('[data-a=role]') && !$('[data-a=swap]'), 'a deleted device page still offers assign, number, role or swap');
        check(/It has no user, room or number/.test(noteText()), 'the deleted banner does not say it has no user, room or number: ' + noteText());
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function () {
        var tries = [serial.slice(1, 8), owner, 'left on the bus', model.split(' ').pop()].concat(/^[A-Z]*-?\d+$/.test(number) ? [number] : []);
        var found = [];
        return tries.reduce(function (p, t) {
          return p.then(function () {
            type($('#q'), t);
            // the greyed groups come once every school's list is in (Filtered out…, then Filtered out and Deleted)
            return waitFor('a Deleted group for "' + t + '"', function () { return $('#deletedGroup'); }, 15000).then(function () {
              check($('#results').compareDocumentPosition($('#deletedGroup')) & 4, 'the Deleted group is not below the devices in inventory');
              var row = $$('#fo tr[data-device="' + serial + '"]').pop();
              check(row && /\d{4}/.test(row.textContent) && /left on the bus/.test(row.textContent), 'the deleted device is not listed for "' + t + '" with its date and reason');
              check(/Last assigned to/.test($('.deleted-list thead').textContent) && row.textContent.indexOf(owner.split(' ')[0]) >= 0, 'the Deleted group does not say who it was last assigned to: ' + row.textContent);
              found.push(t);
            });
          });
        }, Promise.resolve()).then(function () { return found.length; });
      }).then(function (n) {
        type($('#q'), serial);
        key($('#q'), 'Enter');
        return waitFor('the deleted device page', function () { return $('[data-a=undelete]'); }).then(function () { return n; });
      }).then(function (n) {
        $('[data-a=undelete]').click();
        return wait(10800).then(function () { return waitFor('back in inventory', function () { return !/Deleted /.test(noteText()) && $('[data-a=delete]'); }, 10000); }).then(function () {
          var log = ($('.card.log') || {}).textContent || '';
          check(/deleted \S+ by \S+; reason: lost: left on the bus; last known: Last had: user \S+.* \| Google Admin: /.test(log), 'the Undelete Log entry does not say when, why, by whom and what was last known: ' + log.slice(0, 300));
          check(/Nobody/.test(dd('Assigned user') || '') && /Spare/.test(($('.va-h-role') || {}).textContent || ''), 'Undelete did not bring it back as a bare spare: ' + dd('Assigned user') + ' / ' + (($('.va-h-role') || {}).textContent || ''));
          $('[data-back]').click();
          return waitFor('search box', function () { return $('#q'); }).then(function (q) {
            type(q, home);
            key(q, 'Enter');
            return waitFor('the first device again', function () { return $('[data-edit=room]') && $('.serial-big').textContent === home; });
          }).then(function () { return n + ' ways to find it'; });
        });
      });
    }),
    step('Delete… as broken on a device under warranty asks "Delete anyway" before the wait, then deletes it after the 10 seconds (T67, rule 57, rule 91)', function () {
      var home = $('.serial-big').textContent, serial = 'FXT67W1';
      return srvv('addDevice', { serial: serial, school: 'NPS', role: 'spare', model: 'Dell 3120', warrantyEnd: '2099-06-30' }).then(function (r) {
        check(r && r.ok, serial + ' was not added: ' + (r && r.message));
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, serial);
        key(q, 'Enter');
        return waitFor('that device page', function () { return $('[data-a=delete]') && $('.serial-big').textContent === serial; });
      }).then(function () {
        $('[data-a=delete]').click();
        return waitFor('delete box', function () { return $('.modal #why'); });
      }).then(function () {
        $('.modal input[name=why][value=broken]').click();
        $('.modal #ok').click();
        return waitFor('the warranty question', function () { var m = $('.modal'); return m && /Under warranty until 2099-06-30/.test(m.textContent) && m.querySelector('#yes'); }, 5000);
      }).then(function (yes) {
        check(yes.textContent === 'Delete anyway' && /The Log records that you confirmed/.test($('.modal').textContent), 'the question is: ' + $('.modal').textContent);
        check(!$('.btn.pending'), 'the wait started before the question was answered');
        yes.click();
        return waitFor('the wait after the answer', function () { return $('.btn.pending') && /Click to undo/.test($('.btn.pending').textContent); }, 3000).then(function () {
          return waitFor('deleted note', function () { return /Deleted /.test($$('.banner').map(function (x) { return x.textContent; }).join(' ')) && $('[data-a=undelete]'); }, 15000);
        });
      }).then(function () {
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, home);
        key(q, 'Enter');
        return waitFor('the first device again', function () { return $('[data-edit=room]') && $('.serial-big').textContent === home; });
      }).then(function () { return serial + ' deleted after "Delete anyway"'; });
    }),
    step('A deleted device Google Admin still shows ACTIVE: its page says the delete did not finish and Retry Google Admin blanks and deprovisions it (T67, rule 58)', function () {
      var home = $('.serial-big').textContent, serial = 'FXTDJP2';
      return srvv('setGAdminWrites', false, 'self-test').then(function () {
        return srvv('deleteDevice', serial, 'lost: self-test', {});
      }).then(function (r) {
        check(r && r.ok, serial + ' was not deleted: ' + (r && r.message));
        return srvv('setGAdminWrites', true);
      }).then(function () {
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, serial);
        key(q, 'Enter');
        return waitFor('that deleted device page', function () { return $('.serial-big') && $('.serial-big').textContent === serial && $('[data-a=undelete]') && $('[data-a=retry]'); }, 10000);
      }).then(function () {
        check($('#gaLeft') && /did not finish in Google Admin/.test($('#gaLeft').textContent) && /still active/.test($('#gaLeft').textContent), 'the page does not say what is left: ' + (($('#gaLeft') || {}).textContent || ''));
        $('[data-a=retry]').click();
        return wait(10800);
      }).then(function () {
        return waitFor('the retry done', function () { return $('[data-a=undelete]') && !$('[data-a=retry]') && !$('#gaLeft'); }, 10000);
      }).then(function () {
        return srvv('catchUpGAdmin');
      }).then(function () {
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, home);
        key(q, 'Enter');
        return waitFor('the first device again', function () { return $('[data-edit=room]') && $('.serial-big').textContent === home; });
      }).then(function () { return serial + ' retried'; });
    }),
    step('Assign: the picker marks a suspended account and offers "Refresh the user list"; a student at another school asks "Move it to NES"; the suspended account asks "Assign anyway" (T69, rule 69)', function () {
      var home = $('.serial-big').textContent, a = 'FXT69A1', b = 'FXT69A2';
      // asks the server for the device page until the test holds (the click's answer arrives a moment later)
      function until(serial, test) {
        var tries = 0;
        return (function poll() {
          return srvv('devicePage', serial).then(function (d) {
            if (test(d)) return d;
            if (++tries > 80) throw new Error('timed out waiting for ' + serial + ' to change');
            return wait(300).then(poll);
          });
        })();
      }
      function open(serial) {
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); }).then(function (q) {
          type(q, serial);
          key(q, 'Enter');
          return waitFor('that device page', function () { return $('[data-a=assign]') && $('.serial-big').textContent === serial; });
        });
      }
      return srvv('addDevice', { serial: a, school: 'NPS', role: 'spare', model: 'Dell 3120' }).then(function (r) {
        check(r && r.ok, a + ' was not added: ' + (r && r.message));
        return srvv('addDevice', { serial: b, school: 'NPS', role: 'spare', model: 'Dell 3120' });
      }).then(function (r) {
        check(r && r.ok, b + ' was not added: ' + (r && r.message));
        return open(a);
      }).then(function () {
        $('[data-a=assign]').click();
        return waitFor('picker', function () { return $('#pq'); });
      }).then(function (box) {
        check(/Not listed\? Refresh the user list/.test($('#pu').textContent) && /it reads Google Admin and IIQ now/i.test($('#pu').textContent), 'the picker footer says: ' + $('#pu').textContent);
        type(box, 'sutil');
        key(box, 'Enter');
        return waitFor('the school question', function () { var m = $('.modal'); return m && /is at NES/.test(m.textContent) && m.querySelector('#mv'); }, 5000);
      }).then(function (mv) {
        check(/Move it to NES/.test(mv.textContent) && /Keep it at NPS/.test($('.modal #kp').textContent), 'the school question says: ' + $('.modal').textContent);
        mv.click();
        return until(a, function (d) { return /sutil/.test(d.record.person); });
      }).then(function (d) {
        check(d.record.school === 'NES' && /sutil/.test(d.record.person), a + ' is at ' + d.record.school + ' for ' + d.record.person);
        return open(b);
      }).then(function () {
        $('[data-a=assign]').click();
        return waitFor('picker', function () { return $('#pq'); });
      }).then(function (box) {
        type(box, 'efittipaldi31');
        check(/account suspended/.test($('.pick.hi').textContent), 'the suspended account is not marked: ' + $('.pick.hi').textContent);
        key(box, 'Enter');
        keepOthersSoon();
        return waitFor('the suspended question', function () { var m = $('.modal'); return m && /account is suspended/.test(m.textContent) && m.querySelector('#yes'); }, 5000);
      }).then(function (yes) {
        check(yes.textContent === 'Assign anyway', 'the button says ' + yes.textContent);
        yes.click();
        return until(b, function (d) { return /fittipaldi/.test(d.record.person); });
      }).then(function () {
        // put the two people back as they were, so the later steps (the assignments import) see a student with no device
        return srvv('unassignDevice', a, {}).then(function () { return srvv('unassignDevice', b, {}); });
      }).then(function () {
        return open(home);
      }).then(function () { return a + ' moved to NES, ' + b + ' assigned to the suspended account'; });
    }),
    // Rule 91: every question comes before the wait. A library loaner given to a student at another school asks two questions (move
    // the device, make it a personal device); both are on screen before any "Click to undo" appears, nothing is written while they are
    // open, and the 10 seconds start only with the last answer.
    step('Assign asks every question before the 10-second wait: the school question, then "make it a personal device", then "Click to undo" runs and only then is it written (rule 91)', function () {
      var home = $('.serial-big').textContent, a = 'FXASK91';
      var person = function () { return srvv('devicePage', a).then(function (d) { return d.record.person; }); };
      var pending = function () { return $('.btn.pending'); };
      return srvv('addDevice', { serial: a, school: 'NPS', role: 'library loaner', model: 'Dell 3120' }).then(function (r) {
        check(r && r.ok, a + ' was not added: ' + (r && r.message));
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, a);
        key(q, 'Enter');
        return waitFor('that device page', function () { return $('[data-a=assign]') && $('.serial-big').textContent === a; });
      }).then(function () {
        $('[data-a=assign]').click();
        return waitFor('picker', function () { return $('#pq'); });
      }).then(function (box) {
        type(box, 'sutil');
        key(box, 'Enter');
        keepOthersSoon();
        return waitFor('the school question', function () { var m = $('.modal'); return m && /is at NES/.test(m.textContent) && m.querySelector('#mv'); }, 5000);
      }).then(function (mv) {
        check(!pending(), 'a wait was running while the school question was open');
        mv.click();
        return waitFor('the personal-device question', function () { var m = $('.modal'); return m && /personal device/.test(m.textContent) && m.querySelector('#yes'); }, 5000);
      }).then(function (yes) {
        check(!pending(), 'a wait was running while the personal-device question was open');
        return wait(1500).then(person).then(function (who) {
          check(who === '', 'the device was given to ' + who + ' while a question was still open');
          yes.click();
          return waitFor('the wait after the last answer', function () { return pending() && /Click to undo/.test(pending().textContent); }, 3000);
        });
      }).then(function () {
        return wait(3000).then(person).then(function (who) {
          check(who === '', 'written during the wait: ' + who);
          return waitFor('assigned', function () { return !pending() && $('[data-a=unassign]'); }, 15000);
        });
      }).then(function () {
        return person();
      }).then(function (who) {
        check(/sutil/.test(who), a + ' went to ' + who);
        return srvv('unassignDevice', a, {});
      }).then(function () {
        return srvv('deleteDevice', a, 'other: self-test', {});
      }).then(function () {
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); }).then(function (q) {
          type(q, home);
          key(q, 'Enter');
          return waitFor('the first device again', function () { return $('[data-edit=room]') && $('.serial-big').textContent === home; });
        });
      }).then(function () { return a + ' asked twice, then written after its wait'; });
    }),
    step('Refresh the user list: any technician starts the users copy from the picker, and the picker says it is refreshing (T69, rule 61)', function () {
      $('[data-a=assign]').click();
      return waitFor('picker', function () { return $('#pr'); }).then(function (link) {
        link.click();
        return waitFor('refreshing', function () { return /Refreshing/.test($('#pm').textContent); });
      }).then(function () {
        return srvv('usersStatus');
      }).then(function (st) {
        check(st.running === true, 'the users copy is not running');
        return srvv('jobCancel', 'copy-people');
      }).then(function () {
        key(document.body, 'Escape');
        return waitFor('picker closed', function () { return !$('.modal'); });
      }).then(function () { return 'the users copy started, then cancelled'; });
    }),
    step('Delete… as broken on a student\'s device offers a replacement: the repair loaner picked asks "make it a personal device", then becomes the student\'s own device in the same step (rule 56)', function () {
      var serial = 'FXMABRX', loaner = 'FX0QMWD', owner;
      $('[data-back]').click();
      return waitFor('search box', function () { return $('#q'); }).then(function (q) {
        type(q, serial);
        key(q, 'Enter');
        return waitFor('that device page', function () { return $('[data-a=delete]') && $('.serial-big').textContent === serial; });
      }).then(function () {
        owner = dd('Assigned user') || '';
        check(owner && !/Nobody/.test(owner), 'the device has no owner: ' + owner);
        $('[data-a=delete]').click();
        return waitFor('delete box', function () { return $('.modal #why'); });
      }).then(function () {
        check($('.modal #rp') && $('.modal #rp').style.display === 'none', 'a replacement is offered before broken or e-waste is picked');
        $('.modal input[name=why][value=broken]').click();
        return waitFor('replacement list', function () { var rp = $('.modal #rp'); return rp && rp.style.display !== 'none' && $('.modal #rpl'); });
      }).then(function (sel) {
        check(Array.prototype.some.call(sel.options, function (o) { return o.value === loaner; }), 'the free repair loaner ' + loaner + ' is not listed');
        sel.value = loaner;
        $('.modal #ok').click();
        return waitFor('the loaner question', function () { var m = $('.modal'); return m && /personal device/.test(m.textContent) && m.querySelector('#yes'); }, 5000);
      }).then(function (yes) {
        check(/frees R1/.test($('.modal').textContent), 'the question does not name the number it frees: ' + $('.modal').textContent);
        yes.click();
        return waitFor('deleted note', function () { return /Deleted /.test($$('.banner').map(function (x) { return x.textContent; }).join(' ')) && $('[data-a=undelete]'); }, 15000);
      }).then(function () {
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, loaner);
        key(q, 'Enter');
        return waitFor('the replacement page', function () { return $('.serial-big') && $('.serial-big').textContent === loaner && dd('Assigned user') === owner; }, 10000);
      }).then(function () {
        check(dd('Device role') === 'Assigned' && !/R1/.test(dd('Loaner/station no.') || ''), 'the replacement is not a plain assigned device: ' + dd('Device role') + ' ' + dd('Loaner/station no.'));
        return owner + ' now has ' + loaner;
      });
    }),
    step('Former users: a device whose owner has left the user list shows "(former)" in Search and on its page, is found by that name, and the owner is not a link (T48)', function () {
      var home = $('.serial-big').textContent, serial = 'FX2NH8K';
      $('[data-back]').click();
      return waitFor('search box', function () { return $('#q'); }).then(function (q) {
        type(q, 'baumgartner');
        return waitFor('the former owner in the list', function () { var r = $('#results tr[data-device="' + serial + '"]'); return r && /Zsolt Baumgartner \(former\)/.test(r.textContent) && r; });
      }).then(function () {
        type($('#q'), 'former');
        check($('#results tr[data-device="' + serial + '"]'), 'a search for "former" does not find it');
        type($('#q'), serial);
        key($('#q'), 'Enter');
        return waitFor('that device page', function () { return $('.serial-big') && $('.serial-big').textContent === serial && dd('Assigned user'); });
      }).then(function (owner) {
        check(/^Zsolt Baumgartner \(former\)$/.test(owner), 'the page shows the owner as: ' + owner);
        check(!$$('dt').filter(function (x) { return x.textContent === 'Assigned user'; })[0].nextElementSibling.querySelector('a'), 'the former owner is a link to a page that does not exist');
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, home);
        key(q, 'Enter');
        return waitFor('the first device again', function () { return $('[data-edit=room]') && $('.serial-big').textContent === home; });
      }).then(function () { return 'Zsolt Baumgartner (former)'; });
    }),
    step('Room required: Role… → Kiosk on a device with no room asks for one, takes no blank, then saves it with the role (T46)', function () {
      // The page left open by the step before is a student's device. An assigned device has no room (owner decision 2026-12-28), so it is unassigned
      // first: the steps below are about a device that can hold a room.
      var serial = $('.serial-big').textContent;
      return Promise.resolve(dd('Device role') === 'Assigned' ? srvv('unassignDevice', serial, {}).then(function () { return openDevicePage(serial, '[data-edit=room]'); }) : null).then(function () {
        check(!$('[data-edit=room]').disabled, 'the room cannot be edited on this device: ' + dd('Device role') + ', ' + dd('Assigned user'));
        $('[data-edit=room]').click();
        return waitFor('room box', function () { return $('#ev'); });
      }).then(function (box) {
        box.value = '';
        $('.modal #ok').click();
        return waitFor('room cleared', function () { return /^—/.test(dd('Room') || ''); });
      }).then(function () {
        $('[data-a=role]').click();
        return waitFor('role picker', function () { return $('#pq'); });
      }).then(function (box) {
        type(box, 'kiosk');
        key(box, 'Enter');
        return waitFor('room box', function () { return $('#rm'); });
      }).then(function (rm) {
        $('.modal #ok').click();
        check($('#rm'), 'a blank room was accepted');
        rm.value = 'Cafe';
        $('.modal #ok').click();
        return waitFor('number box', function () { return $('.modal #nb'); }).then(function () { $('.modal #ok').click(); return wait(10800); }).then(function () { return waitFor('kiosk with its room', function () { return dd('Device role') === 'Kiosk' && /^Cafe/.test(dd('Room') || ''); }, 10000); });
      }).then(function () { return dd('Room'); });
    }),
    step('Room required: a kiosk\'s room cannot be blanked', function () {
      $('[data-edit=room]').click();
      return waitFor('room box', function () { return $('#ev'); }).then(function (box) {
        box.value = '  ';
        $('.modal #ok').click();
        check(/Type the room/.test(toasts()), 'no refusal: ' + toasts());
        $('.modal #no').click();
        check(/^Cafe/.test(dd('Room') || ''), 'room changed: ' + dd('Room'));
        return 'still Cafe';
      });
    }),
    step('Check at Dell answers on the device page', function () {
      $('[data-dell]').click();
      return waitFor('Dell answer', function () { var t = toasts(); return /Dell says|Not a Dell/.test(t) && t; });
    }),
    step('Shelf check: two serials marked seen, one unknown', function () {
      $('[data-tab="search"]') && $('[data-tab="search"]').click();
      return waitFor('shelf button', function () { return $('[data-shelf]'); }).then(function (b) {
        b.click();
        $('#shelfList').value = 'FXCBUPS\nFXAXKG5\nNOSUCH1';
        $('[data-shelf-go]').click();
        return waitFor('shelf result', function () { var o = $('#shelfOut'); return o && /2 marked seen; not in inventory: NOSUCH1/.test(o.textContent) && o.textContent; });
      }).then(function (t) { var back = $('.modal-back'); if (back) back.remove(); return t; });
    }),
    step('Log tab lists the changes with Undo buttons; the search runs on the server and keeps the caret', function () {
      $('[data-tab=log]').click();
      var total;
      return waitFor('log rows', function () { return $$('main tr.tx').length >= 4 && $('#logcount'); }).then(function (c) {
        total = /of ([\d,]+) entries/.exec(c.textContent)[1];
        var box = $('#logq');
        box.focus();
        var before = $('#logcount').textContent;
        box.value = 'edit room';
        box.setSelectionRange(2, 2);
        box.dispatchEvent(new Event('input', { bubbles: true }));
        // the count changes only when the server's answer for this search arrives
        return waitFor('the answer for "edit room"', function () { var t = $('#logcount').textContent; return t !== before && /^[\d,]+ of [\d,]+ entries/.test(t) && !/^0 /.test(t) && t.indexOf(' of ' + total) > 0 && $('#logq').value === 'edit room' && $$('main tr.tx').length && t; }, 8000);
      }).then(function (t) {
        var match = /^([\d,]+) of /.exec(t)[1];
        check(match !== total, 'the search did not narrow the Log: ' + t);
        check(document.activeElement === $('#logq') && $('#logq').selectionStart === 2, 'the search box lost its focus or caret');
        var other = $('#logq');
        other.value = 'zzznomatch';
        other.dispatchEvent(new Event('input', { bubbles: true }));
        return waitFor('no match', function () { return /^0 of /.test($('#logcount').textContent) && $$('main tr.tx').length === 0 && /No entries match/.test($('main tbody').textContent) && $('#logcount').textContent; });
      }).then(function (none) {
        var again = $('#logq');
        again.value = 'edit room';
        again.dispatchEvent(new Event('input', { bubbles: true }));
        return waitFor('rows again', function () { return $$('main tr.tx').length >= 1; }).then(function () { return $$('main tr.tx').length + ' rows for "edit room"; "zzznomatch" gives ' + none; });
      });
    }),
    step('Log: one row per change (When, Technician, Action, Changed, Undo); a click opens its fields', function () {
      var heads = $$('main table.gt > thead th').map(function (th) { return th.textContent.replace(/[⠿▲▼]/g, '').trim(); }).join(', ');
      check(heads === 'When, Technician, Action, Changed, Undo', 'columns: ' + heads);
      var row = $('main tr.tx');
      check(/^Edited room on /.test(row.children[2].textContent), 'action: ' + row.children[2].textContent);
      row.children[2].click();
      return waitFor('fields', function () { var d = $('main tr.det'); return d && /Device.*User.*Field.*Old → new.*Result/.test(d.querySelector('thead').textContent) && /Room/.test(d.textContent) && d; }).then(function (d) {
        var t = d.querySelector('tbody tr').textContent.slice(0, 80);
        $('main tr.tx').children[2].click();
        return waitFor('closed', function () { return !$('main tr.det'); }).then(function () { return t; });
      });
    }),
    step('Look up a hash dialog answers', function () {
      $('[data-hash]').click();
      return waitFor('hash box', function () { return $('#hv'); }).then(function (box) {
        box.value = 'ZZZZZZZZ';
        key(box, 'Enter');
        return waitFor('hash answer', function () { return $('#hr').textContent; });
      }).then(function (t) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return t; });
    }),
    step('Audit: findings load, ranked Fix first', function () {
      $('[data-tab=audit]').click();
      return waitFor('audit rows', function () { return $$('main tbody tr').length > 5; }).then(function () {
        return $$('main tbody tr').length + ' findings; first ' + $('main tbody .lvl').getAttribute('title');
      });
    }),
    step('Audit: the demo\'s columns, no Details or Devices column; the Type filter keeps only Check, and Clear order and filters puts them back', function () {
      var heads = $$('main table[data-gt-id=audit] > thead th').map(function (th) { return th.textContent.replace(/[⠿▲▼]/g, '').trim(); }).join(', ');
      check(heads === 'Type, Finding, Suggested fix, Hide', 'columns: ' + heads);
      check(!$('[data-det]') && !$$('main button').some(function (b) { return /^(Hide )?[Dd]etails$/.test(b.textContent.trim()); }), 'a Details button is still on the Audit');
      var all = $$('main table[data-gt-id=audit] tr.tx').length;
      $('main table[data-gt-id=audit] [data-gf=type]').click();
      return waitFor('filter menu', function () { return $$('[data-gpop] [data-gonly]').length; }).then(function () {
        var opts = $$('[data-gpop] label').map(function (l) { return l.textContent; }).join(' | ');
        var only = $$('[data-gpop] label').filter(function (l) { return /^Check/.test(l.textContent); })[0];
        check(only, 'no Check in the menu: ' + opts);
        only.querySelector('[data-gonly]').click();
        return waitFor('only Check', function () { var r = $$('main table[data-gt-id=audit] tr.tx'); return r.length && r.length < all && r.every(function (x) { return x.querySelector('.tag').textContent === 'Check'; }) && r.length; });
      }).then(function (n) {
        document.body.click();
        $('[data-greset]').click();
        return waitFor('all again', function () { return $$('main table[data-gt-id=audit] tr.tx').length === all && !$('[data-greset]'); }).then(function () { return n + ' Check of ' + all; });
      });
    }),
    step('Audit: accept "Move to NPS/Students/2034" for FXHRBRU; after 7 s the finding is gone', function () {
      type($('#auditq'), 'FXHRBRU');
      return waitFor('the ou finding', function () {
        return $$('[data-fix]').filter(function (b) { return /^Move to Gaston’s grade OU \(NPS\/Students\/2034\)$/.test(b.textContent); })[0];
      }).then(function (b) {
        b.click();
        return wait(50).then(function () {
          check(/Click to undo/.test(b.textContent), 'no undo text');
          type($('#auditq'), 'FXHRBRU'); // a redraw keeps the fix waiting, red
          check($('.btn.pending[data-fix]'), 'the redraw lost the pending fix');
          return wait(7800);
        });
      }).then(function () {
        return waitFor('finding gone', function () {
          return !$$('[data-fix]').some(function (b) { return /^Move to/.test(b.textContent); }) && $('#auditq');
        }, 10000);
      }).then(function () { return toasts(); });
    }),
    step('Audit: the clean swap shows with "Swap both to their apparent users", its evidence lines, and one chip for each of its two devices (T64)', function () {
      type($('#auditq'), 'FXXHMEV');
      return waitFor('swap finding', function () {
        return $$('[data-fix]').filter(function (b) { return b.textContent === 'Swap both to their apparent users'; })[0];
      }).then(function (btn) {
        var row = btn.closest('tr'), chips = $$('.dchip', row);
        check(/^.*Simple swap: .+ and .+ use each other’s Chromebooks\./.test(row.children[1].textContent), 'text: ' + row.children[1].textContent.slice(0, 100));
        check(chips.length === 2 && row.querySelector('.dlink') && row.querySelector('.dlink').textContent === '⇄', 'expected two chips with ⇄ between them, got ' + chips.length);
        chips.forEach(function (c) {
          var labels = $$('dt', c).map(function (d) { return d.textContent; });
          check(['Assigned', 'Used by', 'Last active'].every(function (l) { return labels.indexOf(l) >= 0; }), 'chip rows: ' + labels.join(', '));
          check(/^FX/.test(c.querySelector('.dsn').textContent) && c.querySelector('.dmd').textContent.length > 3, 'serial and model missing: ' + c.textContent.slice(0, 60));
          check(c.classList.contains('x') && c.querySelector('dd.diff'), 'a swapped device\'s "Used by" should be amber');
        });
        check($$('.fev p', row).length === 2 && /used FX\w+ on \d+ of its last \d+ active days; .+ on 0\./.test(row.querySelector('.fev p').textContent), 'evidence: ' + $$('.fev', row).map(function (e) { return e.textContent; }).join('|'));
        check(row.querySelector('.facts'), 'the grey facts line went');
        return row.children[1].textContent.slice(0, 120);
      });
    }),
    step('Audit: a triangle swap shows as one finding; accepting it passes the three users round', function () {
      type($('#auditq'), 'FXJPRD6');
      return waitFor('triangle finding', function () {
        return $$('[data-fix]').filter(function (b) { return b.textContent === 'Swap all three to their apparent users'; })[0];
      }).then(function (b) {
        var text = b.closest('tr').textContent.slice(0, 100);
        check($$('.dchip', b.closest('tr')).length === 3 && $$('.dlink', b.closest('tr')).length === 2, 'a triangle shows three chips with an arrow between each');
        b.click();
        return wait(7800).then(function () {
          return waitFor('triangle gone', function () {
            return !$$('[data-fix]').some(function (x) { return x.textContent === 'Swap all three to their apparent users'; }) && $('#auditq');
          }, 10000);
        }).then(function () {
          var t = text + ' … ' + toasts();
          type($('#auditq'), 'FXXHMEV');
          return waitFor('back to the swap', function () { return $('tr[data-af]'); }).then(function () { return t; });
        });
      });
    }),
    step('Audit: More… in the Hide column opens Hide for this person… (no reason asked) and Hide for this device… (a typed reason); Unhide in Hidden brings each back (T58, rule 44)', function () {
      var prior = $('#auditq').value, label;
      var hiddenRow = function (re) { return $$('details.hid tr.tx').filter(function (r) { return re.test(r.textContent); })[0]; };
      type($('#auditq'), 'FXEVCMB');
      return waitFor('a person finding', function () { return $('tr[data-af^="leaver:"] [data-more]'); }).then(function (more) {
        label = more.closest('tr').children[1].textContent.slice(0, 60);
        check(!$('tr[data-af^="leaver:"] [data-hide-person]'), 'the other ways to hide should wait behind More…');
        more.click();
        return waitFor('more ways', function () { return $('tr[data-af^="leaver:"] [data-hide-person]'); });
      }).then(function (btn) {
        check($('tr[data-af^="leaver:"] [data-more]').textContent === 'Fewer', 'More… did not turn into Fewer');
        check($('tr[data-af^="leaver:"] [data-hide-device]') && $('tr[data-af^="leaver:"] [data-days="30"]'), 'no Hide for this device… or Hide for 30 days beside Hide for this person…');
        btn.click();
        return waitFor('dialog', function () { var m = $('.modal'); return m && /Hide for this person\?/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        check(/if you want to/.test($('.modal').textContent), 'the reason is not marked optional');
        ok.click(); // no reason typed: the reason is optional (rule 44)
        return waitFor('hidden', function () { return /Hidden for /.test(toasts()) && $('details.hid'); });
      }).then(function (hid) {
        check(!hid.open, 'the Hidden section should start closed');
        hid.open = true;
        return waitFor('in Hidden', function () { return hiddenRow(/Hidden for this person on every device/); });
      }).then(function (row) {
        check(!/Hidden for this person on every device by [^:]*: /.test(row.textContent), 'a reason showed that nobody typed: ' + row.textContent.slice(0, 120));
        row.querySelector('[data-unhide]').click();
        return waitFor('back', function () { return !hiddenRow(/Hidden for this person on every device/) && $('tr[data-af^="leaver:"] [data-more]'); });
      }).then(function (more) {
        if (!$('tr[data-af^="leaver:"] [data-hide-device]')) more.click();
        return waitFor('more ways again', function () { return $('tr[data-af^="leaver:"] [data-hide-device]'); });
      }).then(function (btn) {
        btn.click();
        return waitFor('device dialog', function () { var m = $('.modal'); return m && /Hide for this device\?/.test(m.textContent) && m.querySelector('#hp-note'); });
      }).then(function (note) {
        type(note, 'Selftest exception');
        $('.modal #ok').click();
        return waitFor('in Hidden', function () { var h = $('details.hid'); if (h) h.open = true; return hiddenRow(/Hidden on this device for any person.*Selftest exception/); });
      }).then(function (row) {
        row.querySelector('[data-unhide]').click();
        return waitFor('back', function () { return !hiddenRow(/Selftest exception/) && $('#auditq'); });
      }).then(function () { type($('#auditq'), prior); return label; });
    }),
    step('Audit: a leaver\'s device offers "Collected: unassign" and "Not returned: delete as lost" (T67, rule 59)', function () {
      type($('#auditq'), 'FXEVCMB');
      return waitFor('the leaver finding', function () { return $('tr[data-af^="leaver:"]'); }).then(function (row) {
        var labels = $$('[data-fix]', row).map(function (b) { return b.textContent; });
        check(labels.join('|') === 'Collected: unassign|Not returned: delete as lost', 'the leaver fixes are: ' + labels.join('|'));
        type($('#auditq'), '');
        return labels.join(' | ');
      });
    }),
    step('Audit: a Chromebook in Google Admin but not in the record opens Add with what Google holds (user, Asset ID, OU) and a pre-filled choice; Cancel writes nothing (T69, rule 62)', function () {
      type($('#auditq'), 'FXJ4NP1');
      return waitFor('the missing finding', function () { return $('tr[data-af^="missing:"] [data-fix]'); }).then(function (btn) {
        check(/^Add FXJ4NP1/.test(btn.textContent), 'the fix says ' + btn.textContent);
        btn.click();
        return waitFor('the Add dialog', function () { return $('.modal .google-holds'); });
      }).then(function () {
        var m = $('.modal');
        check(/Google Admin already holds these values/.test(m.textContent) && /Nothing in Google Admin changes until you press Add/.test(m.textContent), 'the dialog says: ' + m.textContent.slice(0, 200));
        check(/Asset ID/.test(m.querySelector('.google-holds').textContent) && /OU/.test(m.querySelector('.google-holds').textContent), 'the table lacks Asset ID or OU');
        check(m.querySelector('input[name=adc]:checked') && m.querySelector('input[name=adc]:checked').value === 'spare', 'a spare is not pre-selected');
        m.querySelector('#no').click();
        return wait(300).then(function () { return srvv('searchList', ''); });
      }).then(function (r) {
        check(r.devices.every(function (d) { return d.serial !== 'FXJ4NP1'; }), 'Cancel added the device');
        type($('#auditq'), '');
        return 'Add dialog shown, nothing written';
      });
    }),
    step('Audit: a swap\'s Hide for these people… names both people and hides the finding for both; one Unhide brings it back (T68, rule 44)', function () {
      var prior = $('#auditq').value;
      var hiddenRow = function () { return $$('details.hid tr.tx').filter(function (r) { return /Simple swap/.test(r.textContent); })[0]; };
      type($('#auditq'), 'FXXHMEV');
      return waitFor('the swap finding', function () { return $('tr[data-af^="swap:"] [data-more]'); }).then(function (more) {
        if (!$('tr[data-af^="swap:"] [data-hide-person]')) more.click();
        return waitFor('more ways', function () { return $('tr[data-af^="swap:"] [data-hide-person]'); });
      }).then(function (btn) {
        btn.click();
        return waitFor('the dialog', function () { var m = $('.modal'); return m && /Hide for these people\?/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        var text = $('.modal p').textContent;
        check(/about .+ and .+, on every device/.test(text), 'the dialog should name both people: ' + text);
        ok.click();
        return waitFor('hidden', function () { return /Hidden for /.test(toasts()) && $('details.hid'); });
      }).then(function (hid) {
        hid.open = true;
        return waitFor('in Hidden', function () { return hiddenRow(); });
      }).then(function (row) {
        check(/Hidden for this person on every device/.test(row.textContent), 'the Hidden list says: ' + row.textContent.slice(0, 100));
        check(!$$('tr[data-af^="swap:"]').some(function (r) { return !r.closest('details.hid'); }), 'the swap is still in the list');
        row.querySelector('[data-unhide]').click();
        return waitFor('back in the list', function () { return !hiddenRow() && $$('tr[data-af^="swap:"] [data-more]').length; });
      }).then(function () { type($('#auditq'), prior); return 'one Unhide; the finding is back'; });
    }),
    step('Audit: nothing opens (a click on a row changes nothing) and every finding with a device already shows its chips, with a model, a serial and a date or "none recorded"', function () {
      type($('#auditq'), '');
      var rows = $$('main table.gt tr[data-af]'), before = rows.length;
      check(before > 5, 'no findings');
      rows[0].children[1].click();
      check($$('main table.gt tr[data-af]').length === before && !$('main tr.det'), 'a click on a finding opened or closed something');
      var chips = $$('main table.gt .dchip');
      check(chips.length > before / 2, 'only ' + chips.length + ' chips for ' + before + ' findings');
      check(chips.every(function (c) { return /^FX|^[A-Z0-9]{5,}/.test(c.querySelector('.dsn').textContent) && /Last active/.test(c.textContent) && /\w{3} \d+|none recorded/.test(c.textContent); }), 'a chip is missing its serial or its last active');
      check($$('main table.gt .dchip.dead').length > 0 && $$('main table.gt .dchip.x').length > 0, 'expected red-edged (disabled or deactivated) and amber (not used by its user) chips');
      return chips.length + ' chips on ' + before + ' findings';
    }),
    step('Audit: a student with no device shows the loaner they use as a chip, with "Give … to …" first and "Assign another…" after; Assign… opens the device picker with spares first', function () {
      type($('#auditq'), 'no assigned device');
      return waitFor('no-device finding', function () {
        return $$('button[data-fix]').filter(function (b) { return b.textContent === 'Assign…'; })[0];
      }).then(function (btn) {
        var loaner = $$('tr[data-af^="nodevice:"]').filter(function (r) { return /Library loaner/.test(r.textContent); })[0];
        check(loaner, 'no row for the student who uses a library loaner');
        var chip = loaner.querySelector('.dchip');
        check(chip && /Library loaner L\d+/.test(chip.textContent) && /Used by/.test(chip.textContent) && !chip.classList.contains('x'), 'the loaner\'s chip: ' + (chip && chip.textContent.slice(0, 80)));
        check($$('[data-fix]', loaner).map(function (b) { return b.textContent; }).join('|').replace(/Give \w+ to [^|]+/, 'Give') === 'Give|Assign another…', 'buttons: ' + $$('[data-fix]', loaner).map(function (b) { return b.textContent; }).join('|'));
        check(/^Signed in on \d+ of the last 45 days/.test(loaner.querySelector('.fev').textContent), 'evidence line: ' + loaner.querySelector('.fev').textContent);
        btn.click();
        return waitFor('picker', function () { var p = $('#pl'); return p && $('#pl .pick') && p.textContent.slice(0, 60); });
      }).then(function (t) {
        var back = $('.modal-back');
        if (back) back.parentNode.removeChild(back);
        type($('#auditq'), '');
        return t;
      });
    }),
    step('Escape on a question settles it as Cancel: an Audit fix that asks "make it a personal device" opens with the main button focused, keeps Tab inside, and on Escape writes nothing and gives the fix button back', function () {
      var id, before;
      type($('#auditq'), 'no assigned device');
      return waitFor('a Give fix', function () { return $$('tr[data-af^="nodevice:"] button[data-fix]').filter(function (b) { return /^Give /.test(b.textContent); })[0]; }).then(function (btn) {
        id = btn.closest('tr').getAttribute('data-af');
        before = btn.textContent;
        btn.click();
        return waitFor('the question', function () { var m = $('.modal'); return m && /personal device/.test(m.textContent) && m.querySelector('#yes'); }, 12000);
      }).then(function (yes) {
        var m = $('.modal');
        check(m.getAttribute('role') === 'dialog' && m.getAttribute('aria-modal') === 'true', 'the dialog is not announced as one');
        check(document.activeElement === yes, 'the main button does not have focus: ' + (document.activeElement && (document.activeElement.id || document.activeElement.tagName)));
        $('#no', m).focus();
        key($('#no', m), 'Tab');
        check(document.activeElement === yes, 'Tab from the last button leaves the dialog');
        $$('.toast').forEach(function (t) { t.parentNode.removeChild(t); });
        key(document.body, 'Escape');
        return waitFor('the dialog closed and the fix answered', function () { return !$('.modal') && /Nothing was written/.test(toasts()); }, 8000);
      }).then(function () {
        return waitFor('the fix button back', function () {
          var row = $('tr[data-af="' + id + '"]');
          return row && $$('button[data-fix]', row).length && $$('button[data-fix]', row).every(function (b) { return !b.disabled && !b.classList.contains('pending'); }) && row;
        }, 8000);
      }).then(function (row) {
        check($$('button[data-fix]', row)[0].textContent === before, 'the fix says ' + $$('button[data-fix]', row)[0].textContent + ', not ' + before);
        type($('#auditq'), '');
        return 'asked, focus on the main button, Tab kept inside, Escape = Cancel, finding still open';
      });
    }),
    step('Audit: "Assign to <person>" asks what happens to their other device before the wait, as the device page does; Cancel writes nothing (rules 66, 69)', function () {
      type($('#auditq'), 'FX1CHTJ');
      return waitFor('the assign fix', function () {
        return $$('tr[data-af="annotated:FX1CHTJ"] button[data-fix]').filter(function (b) { return /^Assign to Rene Arnoux$/.test(b.textContent); })[0];
      }, 15000).then(function (btn) {
        $$('.toast').forEach(function (t) { t.parentNode.removeChild(t); });
        btn.click();
        return waitFor('the question about the other device', function () { var m = $('.modal'); return m && /already has FXPWGRN/.test(m.textContent) && m.querySelector('#cn'); }, 8000);
      }).then(function (cn) {
        var m = $('.modal');
        check(m.querySelector('#sp') && m.querySelector('#kp'), 'the answers: ' + m.textContent);
        check(!$('.btn.pending'), 'a countdown was already running while the question was open');
        cn.click();
        return waitFor('the question closed and the fix answered', function () { return !$('.modal') && /Nothing was written/.test(toasts()); }, 8000);
      }).then(function () {
        check(!$('.btn.pending'), 'Cancel started a countdown');
        type($('#auditq'), '');
        return 'asked about FXPWGRN first; Cancel wrote nothing';
      });
    }),
    step('Escape on "Move the device?" settles it as Cancel: nothing is written and the next Assign opens its picker (rule 69)', function () {
      var a = 'FXESC001';
      return srvv('addDevice', { serial: a, school: 'NPS', role: 'spare', model: 'Dell 3120' }).then(function (r) {
        check(r && r.ok, a + ' was not added: ' + (r && r.message));
        $('[data-tab=search]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, a);
        key(q, 'Enter');
        return waitFor('that device page', function () { return $('[data-a=assign]') && $('.serial-big').textContent === a; });
      }).then(function () {
        $('[data-a=assign]').click();
        return waitFor('picker', function () { return $('#pq'); });
      }).then(function (box) {
        type(box, 'sutil');
        key(box, 'Enter');
        return waitFor('the school question', function () { var m = $('.modal'); return m && /is at NES/.test(m.textContent) && m.querySelector('#mv'); }, 5000);
      }).then(function (mv) {
        check(document.activeElement === mv, 'the main button does not have focus');
        $$('.toast').forEach(function (t) { t.parentNode.removeChild(t); });
        key(document.body, 'Escape');
        return waitFor('closed and answered', function () { return !$('.modal') && /Nothing was written/.test(toasts()); }, 8000);
      }).then(function () {
        return srvv('devicePage', a);
      }).then(function (d) {
        check(d.record.school === 'NPS' && !d.record.person, 'Escape wrote something: ' + d.record.school + ' ' + d.record.person);
        return waitFor('the page back', function () { return $('[data-a=assign]'); });
      }).then(function (b) {
        b.click();
        return waitFor('a picker that opens again', function () { return $('#pq'); });
      }).then(function () {
        var back = $('.modal-back');
        back.parentNode.removeChild(back);
        return srvv('deleteDevice', a, 'other: self-test');
      }).then(function () {
        $('[data-tab=audit]').click(); // the steps after this one work on the Audit tab
        return waitFor('the Audit', function () { return $('#auditq'); });
      }).then(function () { return a + ' still a spare at NPS after Escape'; });
    }),
    step('Audit: a Windows spare in PDQ is a quiet Check ("deliberate?") with Change role… (no Remove it from PDQ…); Change role… to a kiosk asks for a room (T46, T73 rule 60)', function () {
      type($('#auditq'), 'is not a Chromebook');
      return waitFor('the finding', function () { return $$('button[data-fix]').filter(function (b) { return b.textContent === 'Change role…'; })[0]; }).then(function (ch) {
        var row = ch.closest('tr'), pc = row.querySelector('.dchip');
        check(pc && /PDQ name/.test(pc.textContent) && /Spare/.test(pc.textContent) && !/none recorded/.test(pc.textContent), 'a Windows device\'s chip comes from PDQ: ' + (pc && pc.textContent.slice(0, 100)));
        check(row.querySelector('.tag.check') && !row.querySelector('.tag.fix'), 'a Check, not a Fix: ' + row.querySelector('.tag').textContent);
        check(/Deliberate\?/.test(row.textContent), 'the finding does not ask whether it is deliberate: ' + row.textContent.slice(0, 160));
        check(!$$('button[data-fix]').some(function (b) { return b.textContent === 'Remove it from PDQ…'; }), 'a Windows spare is offered a remove-it-from-PDQ push');
        ch.click();
        return waitFor('role box', function () { return $('#fv-role'); });
      }).then(function (sel) {
        check(!Array.prototype.some.call(sel.options, function (o) { return o.value === 'spare' || o.value === 'assigned'; }), 'Spare and Assigned should not be offered');
        sel.value = 'kiosk';
        $('.modal #ok').click();
        check($('#fv-room') && /Type the room/.test(toasts()), 'a kiosk with no room was accepted: ' + toasts());
        var back = $('.modal-back');
        if (back) back.parentNode.removeChild(back);
        type($('#auditq'), '');
        return 'one choice';
      });
    }),
    // Rule 88: the answer to the Windows-spare-in-PDQ Check is kept on the device and shown on its page.
    step('Audit: "Deliberately a spare" answers the Windows spare in PDQ: after the 7 seconds the finding is gone for good, and the device page shows the tag (rule 88)', function () {
      var serial;
      type($('#auditq'), 'is not a Chromebook');
      // not FX8JMV8: a later step reads both of its marks
      return waitFor('the finding', function () { return $$('button[data-fix]').filter(function (b) { return b.textContent === 'Deliberately a spare' && !/spareInPdq:FX8JMV8$/.test(b.closest('tr').getAttribute('data-af')); })[0]; }).then(function (b) {
        var row = b.closest('tr');
        serial = row.getAttribute('data-af').split(':')[1];
        check(row.querySelector('.tag.check') && /Deliberate\?/.test(row.textContent), 'a quiet Check that asks: ' + row.textContent.slice(0, 160));
        check(!$$('button[data-fix]', row).some(function (x) { return /Remove it from PDQ/.test(x.textContent); }), 'a Windows spare is offered a remove-it-from-PDQ push');
        b.click();
        return waitFor('the 7 second wait', function () { return $('.btn.pending[data-fix]') && /Click to undo/.test($('.btn.pending[data-fix]').textContent); }, 5000);
      }).then(function () {
        return waitFor('the finding gone', function () { return !$('tr[data-af="spareInPdq:' + serial + '"]') && $('#auditq'); }, 15000);
      }).then(function () {
        return srvv('devicePage', serial);
      }).then(function (d) {
        check(d.record.deliberateSpare === 'yes' && d.record.role === 'spare', serial + ' holds ' + d.record.deliberateSpare + ' as a ' + d.record.role);
        type($('#auditq'), '');
        $('[data-tab=search]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function (q) {
        type(q, serial);
        key(q, 'Enter');
        return waitFor('its page with the tag', function () { return $('.serial-big') && $('.serial-big').textContent === serial && $('#deliberateSpare'); }, 10000);
      }).then(function (tag) {
        check(/Deliberately a spare/.test(tag.textContent), 'the tag says: ' + tag.textContent);
        $('[data-tab=audit]').click();
        return waitFor('audit table', function () { return $('table[data-gt-id=audit]') && $('#auditq'); });
      }).then(function () {
        type($('#auditq'), serial);
        return wait(300);
      }).then(function () {
        check(!$('tr[data-af="spareInPdq:' + serial + '"]'), 'the finding came back after a reload');
        type($('#auditq'), '');
        return serial + ' answered, tagged, and does not come back';
      });
    }),
    step('Audit: Hide moves the finding to Hidden at the bottom; Unhide brings it back', function () {
      type($('#auditq'), 'FXN51LR');
      var id;
      return waitFor('idle finding', function () { return $('tr[data-af] [data-hide]:not([data-days])'); }).then(function (b) {
        id = b.closest('tr').getAttribute('data-af');
        b.click();
        return waitFor('hidden', function () { return /listed under Hidden/.test(toasts()) && $('details.hid tr[data-af="' + id + '"]') && !$('table[data-gt-id=audit] tr[data-af="' + id + '"]'); });
      }).then(function () {
        $('details.hid').open = true;
        $('details.hid tr[data-af="' + id + '"] [data-unhide]').click();
        return waitFor('back', function () { return $('table[data-gt-id=audit] tr[data-af="' + id + '"]') && !$('details.hid tr[data-af="' + id + '"]'); });
      }).then(function () { return id; });
    }),
    // Rule 85: a class year with an OU under two schools at once is one top-level Fix, outside the summer switching.
    step('Audit: a class year whose OU sits under two schools is the first Fix, "Class year in two schools", with both OUs and their device counts as evidence and no one-click fix (rule 85)', function () {
      var reopen = function () {
        $('[data-tab=search]').click();
        return waitFor('search box', function () { return $('#q'); }).then(function () {
          $('[data-tab=audit]').click();
          return waitFor('audit table', function () { return $('table[data-gt-id=audit]') && $('#auditq'); });
        });
      };
      return fake('orgUnit', { path: '/NHS/Students/2033' }).then(reopen).then(function () {
        chooseSchool('All');
        type($('#auditq'), 'class of 2033');
        return waitFor('the finding', function () { return $('tr[data-af="classYearTwoSchools:2033"]'); }, 20000);
      }).then(function (row) {
        check(row.querySelector('.tag.fix'), 'a Fix: ' + row.querySelector('.tag').textContent);
        check(/has an OU at NPS and NHS in Google Admin\. It probably belongs to NHS, the higher school/.test(row.textContent), 'the text: ' + row.textContent.slice(0, 200));
        check(/NPS\/Students\/2033: \d+ devices in Google Admin, \d+ students/.test(row.textContent) && /NHS\/Students\/2033: 0 devices/.test(row.textContent), 'both OUs with their counts: ' + row.textContent.slice(0, 400));
        var btns = $$('button[data-fix]', row);
        check(btns.length === 1 && /Fix it in Google Admin/.test(btns[0].textContent), 'one button, a manual step: ' + btns.map(function (b) { return b.textContent; }).join('|'));
        type($('#auditq'), '');
        return waitFor('cleared', function () { return $$('table[data-gt-id=audit] tr[data-af]')[0]; });
      }).then(function (first) {
        check(first.getAttribute('data-af') === 'classYearTwoSchools:2033', 'the first row of the list is ' + first.getAttribute('data-af'));
        return fake('removeOrgUnit', { path: '/NHS/Students/2033' }).then(reopen);
      }).then(function () {
        return waitFor('gone', function () { return !$('tr[data-af="classYearTwoSchools:2033"]'); }, 20000);
      }).then(function () { return 'shown first, then gone when the second OU was'; });
    }),
    step('Management: Status shows writes and the four copies', function () {
      var tab = $('[data-tab=management]');
      check(tab, 'no Management tab');
      tab.click();
      return waitFor('copies', function () { return $$('[data-copy-run]').length === 4; }).then(function () {
        check(/On\. Every change writes the GAdmin fields right away/.test($('main').textContent), 'writes not on');
      });
    }),
    step('Management: Technicians list', function () {
      $('[data-mgmt=techs]').click();
      return waitFor('techs', function () { return $$('main tbody tr').length >= 6; }).then(function (n) { return n === true ? '' : ''; });
    }),
    step('Management: Import offers four types, each with its columns and a sample file to download (T53, T55)', function () {
      $('[data-mgmt=import]').click();
      return waitFor('four type cards', function () { return $$('[data-imp-type]').length === 4 && $$('[data-imp-sample]').length === 4; }).then(function () {
        var text = $('main').textContent;
        ['Devices', 'Device assignments', 'Students', 'Staff'].forEach(function (t) { check(text.indexOf(t) >= 0, 'no ' + t + ' card'); });
        check(/Needed: Serial, School, Role\. Also read: Room, Model, Number, Warranty end, Email\./.test(text), 'the devices card does not name its columns');
        check(/Needed: Serial, Email or ID\. Also read: Action,/.test(text), 'the assignments card does not name its columns');
        check(/Every file is reviewed first/.test(text), 'no review promise');
        $('[data-imp-sample=assignments]').click();
        return waitFor('sample saved', function () { return /Saved sample-device-assignments\.csv/.test(toasts()); });
      }).then(function () { return 'sample downloads'; });
    }),
    step('Management: Import (devices): the imports folder lists the file but not the four sample files; the review shows its rows', function () {
      $('[data-mgmt=import]').click();
      return waitFor('type cards', function () { return $('[data-imp-type=devices]'); }).then(function (c) {
        c.click();
        return waitFor('the file', function () { return $('[data-imp-file]'); });
      }).then(function () {
        var names = $$('[data-imp-file]').map(function (x) { return x.closest('tr').firstChild.textContent; }).sort();
        check(names.join(',') === 'F1 new devices (Google Sheet),f1-new-devices.xlsx,new-devices-sample.csv', 'the folder lists ' + names.join(', '));
        impFileBtn('new-devices-sample.csv').click();
        return waitFor('review', function () { return $('[data-imp-run]') && /5CDFOLDER1/.test($('main').textContent) && /from new-devices-sample\.csv/.test($('main').textContent) && $('[data-imp-run]'); });
      }).then(function (b) {
        check(!b.disabled && /Import 2 devices/.test(b.textContent), 'the import button says ' + b.textContent);
        check(/2 will be added/.test($('main').textContent), 'no count line');
        // the tick "Also write these to Google Admin": off until the first live run is dated (none is, here), and one sentence for each choice
        var tick = $('#impgoogle-box');
        check(tick && !tick.checked && /Not ticked: only the master record and the Log are saved and nothing is queued/.test($('#impgoogle-says').textContent), 'the Google Admin tick is missing or ticked: ' + (tick ? tick.checked : 'none'));
        tick.checked = true; tick.dispatchEvent(new Event('change', { bubbles: true }));
        check(/Ticked: each device is also queued for Google Admin/.test($('#impgoogle-says').textContent), 'the sentence does not change with the tick');
        $('#impgoogle-box').checked = false; $('#impgoogle-box').dispatchEvent(new Event('change', { bubbles: true }));
        $('[data-imp-back=file]').click();
        return waitFor('the file page again', function () { return $('#impcsv') && $('[data-imp-back=type]'); });
      }).then(function (back) {
        back.click();
        return waitFor('types again', function () { return $('[data-imp-type=devices]'); });
      }).then(function () { return 'review reached from the folder'; });
    }),
    step('Management: Import (devices): problem rows hold Import back until each is fixed or skipped; a deleted serial is ticked to undelete; Import runs after 10 s', function () {
      var imp = function (selector) { return waitFor('control ' + selector, function () { return $(selector); }); };
      var gone = function (selector) { return waitFor(selector + ' gone', function () { return !$(selector) && !/Checking…/.test($('main').textContent); }); };
      var pick = function (selector, v) { var el = $(selector); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
      return new Promise(function (ok, bad) { window.google.script.run.withSuccessHandler(ok).withFailureHandler(function (e) { bad(new Error(e.message || e)); }).deleteDevice('FXAEG3D', 'lost: left on a bus', { warrantyOk: true }); }).then(function (r) {
        check(r && r.ok, 'FXAEG3D was not deleted: ' + (r && r.message));
        $('[data-mgmt=import]').click();
        return imp('[data-imp-type=devices]');
      }).then(function (c) {
        c.click();
        return imp('#impcsv');
      }).then(function (box) {
        box.value = 'Serial,Model,School,Role,Room\n5CDSELF1,Dell 3120,NPS,Spare,\n5CDSELF2,Dell 3120,NPS,Library Loaner,\nFXVM0SD,Dell 3100,NPS,Spare,\n5CDSELF3,Dell 3120,NPS,,\n5CDSELF4,Dell 3120,NPS,Kiosk,\n5CDSELF1,Dell 3120,NHS,Spare,\nFXAEG3D,,NPS,Spare,\n5CDSELF5,Dell 3120,,Spare,';
        $('[data-imp-preview]').click();
        return waitFor('review', function () { return $('[data-imp-run]') && /5CDSELF3/.test($('main').textContent) && $('[data-imp-run]'); });
      }).then(function (b) {
        var text = $('main').textContent;
        check(b.disabled, 'Import is on while rows have a problem');
        check(/4 rows need a decision/.test(text), 'the banner does not count 4 rows: ' + $('.banner').textContent);
        check(/Role is required/.test(text) && /Room is required: a kiosk needs one/.test(text) && /Also on line 2/.test(text) && /School must be one of/.test(text), 'a problem is not named');
        check(/Already in the record/.test(text), 'an existing serial is not marked');
        var del = $('#impdel');
        check(del && /FXAEG3D/.test(del.textContent) && /was deleted before/.test(del.textContent), 'no Deleted devices group');
        check(!del.querySelector('[data-imp-undel]').checked, 'the deleted serial is ticked by default');
        pick('[data-imp-pick=role]', 'spare');
        return gone('[data-imp-pick=role]');
      }).then(function () {
        check($('[data-imp-run]').disabled, 'Import came on with 3 rows left');
        type($('[data-imp-text=room]'), 'Library');
        $('[data-imp-set=room]').click();
        return gone('[data-imp-text=room]');
      }).then(function () {
        pick('[data-imp-pick=school]', 'NPS');
        return gone('[data-imp-pick=school]');
      }).then(function () {
        check($('[data-imp-run]').disabled && /1 row needs a decision/.test($('.banner').textContent), 'the duplicate should be the last one open');
        $$('.imp-ask [data-imp-do=skip]')[0].click();
        return waitFor('no banner', function () { return !$('.banner') && !$('[data-imp-run]').disabled; });
      }).then(function () {
        $('[data-imp-undel]').click();
        return waitFor('undelete counted', function () { return /1 will be undeleted/.test($('main').textContent); });
      }).then(function () {
        var b = $('[data-imp-run]');
        check(/Import 6 devices/.test(b.textContent), 'the button says ' + b.textContent + ' (5 new, 1 undeleted)');
        b.click();
        return wait(10800).then(function () { return waitFor('imported', function () { return $('[data-imp-type=devices]') && /Imported 6 devices/.test(toasts()); }, 10000); });
      }).then(function () { return toasts(); });
    }),
    step('Management: Import (device assignments): an unknown user, a held device and a loaner are each answered on the review; the picker finds a person', function () {
      var gone = function (selector) { return waitFor(selector + ' gone', function () { return !$(selector) && !/Checking…/.test($('main').textContent); }); };
      $('[data-mgmt=import]').click();
      return waitFor('type cards', function () { return $('[data-imp-type=assignments]'); }).then(function (c) {
        c.click();
        return waitFor('file box', function () { return $('#impcsv'); });
      }).then(function (box) {
        check(/Action/.test($('main').textContent) && /replace/.test($('main').textContent), 'the help does not name the Action column');
        box.value = 'Action,Serial,Email,ID,Name,Grade\nassign,FX0SRET,mchilton33@nssk12.org,999570,,\nassign,FX1XDZU,npiquetjr33@nssk12.org,,,\nassign,FXP0BRW,ghost77@nssk12.org,,,\nadd,FXW6W40,mchilton33@nssk12.org,,,';
        $('[data-imp-preview]').click();
        return waitFor('review', function () { return $('[data-imp-run]') && /FXP0BRW/.test($('main').textContent) && $('[data-imp-run]'); });
      }).then(function (b) {
        var text = $('main').textContent;
        check(b.disabled && /3 rows need a decision/.test($('.banner').textContent), 'expected 3 rows to decide: ' + ($('.banner') || {}).textContent);
        check(/is assigned to/.test(text), 'the held device is not named');
        check(/ghost77/.test(text), 'the unknown user is not shown');
        check(/personal device/.test(text), 'the loaner is not asked about');
        var give = $$('.imp-ask button').filter(function (x) { return /Give it to this user|Replace|Add:/.test(x.textContent); })[0];
        check(give, 'no conflict button');
        give.click();
        return gone('.imp-ask [data-imp-do="action=add"]');
      }).then(function () {
        var ok = $('[data-imp-do="ok=personal"]');
        check(ok, 'no "Make it a personal device" button');
        ok.click();
        return gone('[data-imp-do="ok=personal"]');
      }).then(function () {
        var pick = $$('.imp-ask [data-imp-do=pick]')[0];
        check(pick, 'no Pick another person button for the unknown user');
        pick.click();
        return waitFor('picker', function () { return $('.modal #pq'); });
      }).then(function (q) {
        type(q, 'Sutil');
        return waitFor('a match', function () { return /Sutil/.test(($('#pl') || {}).textContent || ''); }).then(function () { key(q, 'Enter'); });
      }).then(function () {
        // T69, rule 69: the picked student is at NES and the device at NPS, so the review asks "move the device?"
        return waitFor('the school question', function () { return $('[data-imp-do="ok=move"]'); });
      }).then(function (mv) {
        check(/Move it to NES/.test(mv.textContent) && $('[data-imp-do="ok=school"]') && /Keep it at NPS/.test($('[data-imp-do="ok=school"]').textContent), 'the school question buttons: ' + mv.textContent);
        check($('#impusers') && /new students appear after the nightly copy/i.test($('#impusers').textContent), 'the review does not say new students appear after the nightly copy');
        // every row that asks (the picked student, and any other row whose user is at another school) is answered "move it"
        var answerAll = function () {
          var b = $('[data-imp-do="ok=move"]');
          if (!b) return Promise.resolve();
          b.click();
          return wait(300).then(function () { return waitFor('the review again', function () { return !/Checking…/.test($('main').textContent); }); }).then(answerAll);
        };
        return answerAll().then(function () { return waitFor('all answered', function () { return !$('.banner') && $('[data-imp-run]') && !$('[data-imp-run]').disabled; }); })
          .catch(function (e) { throw new Error(e.message + '; banner: ' + (($('.banner') || {}).textContent || 'none') + '; open asks: ' + $$('.imp-ask').map(function (x) { return x.textContent; }).join(' || ')); });
      }).then(function () {
        var b = $('[data-imp-run]');
        check(/Import 4 assignment rows/.test(b.textContent), 'the button says ' + b.textContent);
        check(/Sutil/.test($('main').textContent), 'the picked person is not on the row');
        $('[data-imp-back=file]').click();
        return waitFor('the file page again', function () { return $('#impcsv') && $('[data-imp-back=type]'); });
      }).then(function (back) {
        back.click();
        return waitFor('types', function () { return $('[data-imp-type]'); });
      }).then(function () { return 'import left unrun'; });
    }),
    step('Management: Import (students): a roster compare lists what is missing and what differs, shows no Import button, exports to CSV and ends with Done', function () {
      $('[data-mgmt=import]').click();
      return waitFor('type cards', function () { return $('[data-imp-type=students]'); }).then(function (c) {
        c.click();
        return waitFor('file box', function () { return $('#impcsv'); });
      }).then(function (box) {
        box.value = 'Student_Number,Last_Name,First_Name,Grade,School,Email\n999570,Chilton,Max,7,NPS,mchilton33@nssk12.org\n999273,Piquet Jr.,Nelson,6,NPS,npiquetjr33@nssk12.org\n999888,Madeup,Mia,5,NPS,mmadeup@nssk12.org';
        $('[data-imp-preview]').click();
        return waitFor('compare', function () { return $('[data-imp-export]'); });
      }).then(function () {
        var text = $('main').textContent;
        check(!$('[data-imp-run]'), 'a roster compare has an Import button');
        check(/Nothing is changed/.test(text), 'no "Nothing is changed"');
        check(/In the file, missing from Google \(1\)/.test(text) && /mmadeup@nssk12\.org/.test(text), 'the made-up student is not listed as missing from Google');
        check(/Differences \(1\)/.test(text) && /Grade: 7 → 6/.test(text), 'the grade difference is not shown: ' + text.slice(0, 600));
        check(/In Google, missing from the file/.test(text), 'no "missing from the file" list');
        $('[data-imp-export]').click();
        return waitFor('exported', function () { return /rows exported/.test(toasts()); });
      }).then(function () {
        $('[data-imp-done]').click();
        return waitFor('back at the types', function () { return $('[data-imp-type=students]') && !$('[data-imp-export]'); });
      }).then(function () { return toasts(); });
    }),
    step('Management: Import (devices) from a file in the imports folder: after 10 s the file moves to imported/, the page says where it went, and the folder list no longer has it (T54)', function () {
      $('[data-mgmt=import]').click();
      return waitFor('type cards', function () { return $('[data-imp-type=devices]'); }).then(function (c) {
        c.click();
        return waitFor('the file', function () { return impFileBtn('new-devices-sample.csv'); });
      }).then(function (f) {
        f.click();
        return waitFor('review', function () { return $('[data-imp-run]') && !$('[data-imp-run]').disabled && /from new-devices-sample\.csv/.test($('main').textContent) && $('[data-imp-run]'); });
      }).then(function (b) {
        check(/Import 2 devices/.test(b.textContent), 'the button says ' + b.textContent);
        b.click();
        return wait(10800).then(function () { return waitFor('the toast', function () { return /The file moved to tech-inventory-imports\/imported\//.test(toasts()) && toasts(); }, 10000); });
      }).then(function (t) {
        check(/The file moved to tech-inventory-imports\/imported\/\d{4}-\d\d-\d\d devices \(sdomenicali\) new-devices-sample\.csv/.test(t), 'the toast does not say where the file went: ' + t);
        return waitFor('types again', function () { return $('[data-imp-type=devices]'); }).then(function (c) {
          c.click();
          return waitFor('the folder list without it', function () { return $$('[data-imp-file]').length === 2 && !impFileBtn('new-devices-sample.csv'); }, 8000);
        });
      }).then(function () {
        $('[data-imp-back=type]').click();
        return waitFor('types again', function () { return $('[data-imp-type=devices]'); });
      }).then(function () { return 'moved'; });
    }),
    step('Management: Bulk actions: a grade button selects its devices; a second click takes them out', function () {
      $('[data-mgmt=bulk]').click();
      return waitFor('grade 5 button with its count', function () { var b = $('[data-sel-key="grade:5"]'); return b && b.querySelector('.cnt') && b; }).then(function (b) {
        var n = btnCount(b);
        check(n > 0, 'grade 5 has no devices');
        b.click();
        return waitFor('grade 5 selected', function () { return selected() === n; }).then(function () {
          check($('[data-sel-key="grade:5"]').classList.contains('on'), 'the grade 5 button is not on');
          check(!$('[data-sel-key="grade:6"]').classList.contains('on'), 'the grade 6 button is on');
          $('[data-sel-key="grade:5"]').click();
          return waitFor('empty again', function () { return selected() === 0 && /Nothing selected yet/.test($('#bsel').textContent); });
        }).then(function () { check(!$('[data-sel-key="grade:5"]').classList.contains('on'), 'the grade 5 button is still on'); return 'grade 5: ' + n + ' devices in, then out'; });
      });
    }),
    step('Management: Bulk actions: a school role button (NPS Spare) selects its devices; ✕ takes one out', function () {
      return waitFor('NPS spare button', function () { return $('[data-sel-key="role:NPS:spare"]'); }).then(function (b) {
        check(/Spare/.test(b.textContent), 'the role button says ' + b.textContent);
        var n = btnCount(b);
        check(n > 1, 'NPS has ' + n + ' spares');
        b.click();
        return waitFor('spares selected', function () { return selected() === n; }).then(function () {
          check($('[data-sel-key="role:NPS:spare"]').classList.contains('on'), 'the NPS Spare button is not on');
          check($$('[data-sel-rm]').length === n, 'the list shows ' + $$('[data-sel-rm]').length + ' rows for ' + n);
          $('[data-sel-rm]').click();
          return waitFor('one fewer', function () { return selected() === n - 1; });
        }).then(function () {
          check(!$('[data-sel-key="role:NPS:spare"]').classList.contains('on'), 'the NPS Spare button is still on with a device out');
          return 'NPS Spare: ' + n + ', then ' + (n - 1);
        });
      });
    }),
    step('Management: Bulk actions: Add serials joins the selection (an unknown one is flagged)', function () {
      var before = selected();
      type($('#bser'), 'FXVM0SD fxhrbru NOSUCH99');
      $('[data-sel-add]').click();
      return waitFor('three added', function () { return selected() === before + 3 && /Added 3 serials/.test(toasts()) && /Not in the record: NOSUCH99/.test(toasts()); }).then(function () {
        check($('#bser').value === '', 'the box was not emptied');
        check(/Not in the record/.test($('#bsel').textContent), 'the list does not flag the unknown serial');
        return toasts();
      });
    }),
    step('Management: Bulk actions: Preview and Run a room change on a small selection (one run, no part numbers)', function () {
      var n = selected();
      var sel = $('#bact'); sel.value = 'room'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      return waitFor('room box', function () { return $('#bval'); }).then(function (v) {
        type(v, 'B12');
        $('[data-bulk-preview]').click();
        return waitFor('run button', function () { return $('[data-bulk-run]'); });
      }).then(function (b) {
        var said = b.textContent;
        // FXHRBRU is assigned (FXVM0SD became a loaner earlier): an assigned device has no room (owner decision 2026-12-28), so a room run skips it with that reason
        check(said === 'Run on ' + (n - 2) + ' devices', 'the run button says "' + said + '" for ' + n + ' selected, one not in the record and one assigned');
        check(/2 with a problem/.test($('#bchange').textContent), 'the unknown serial and the assigned device are not problems: ' + $('#bchange').textContent);
        b.click();
        return wait(10800).then(function () { return waitFor('done', function () { return selected() === 0 && !$('[data-bulk-run]') && said; }, 10000); });
      }).then(function (said) { return said + '; ' + toasts(); });
    }),
    step('Management: Bulk actions: unassigning Windows laptops says once, in the preview, to move their Active Directory OUs by hand', function () {
      type($('#bser'), 'FX3T600 FX7DWGD FX6VH96');
      $('[data-sel-add]').click();
      return waitFor('three added', function () { return selected() === 3; }).then(function () {
        var sel = $('#bact'); sel.value = 'unassign'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        return waitFor('preview button', function () { return $('[data-bulk-preview]'); });
      }).then(function (b) {
        b.click();
        return waitFor('OU line', function () { return $('#bou'); });
      }).then(function (line) {
        var said = line.textContent;
        check(/^Move these 3 devices' Active Directory OUs by hand: spare at NPS \(FX/.test(said), 'the OU line says: ' + said);
        $('[data-sel-clear]').click();
        return waitFor('cleared', function () { return selected() === 0; }).then(function () {
          var sel = $('#bact'); sel.value = 'room'; sel.dispatchEvent(new Event('change', { bubbles: true }));
          return waitFor('room box', function () { return $('#bval'); });
        }).then(function () { return said; });
      });
    }),
    step('Management: Bulk actions: deleting a device still under warranty says so in the preview and asks "Delete anyway"; the run then deletes it (T67, rule 57)', function () {
      var serial = 'FXT67B1';
      return srvv('addDevice', { serial: serial, school: 'NPS', role: 'spare', model: 'Dell 3120', warrantyEnd: '2099-06-30' }).then(function (r) {
        check(r && r.ok, serial + ' was not added: ' + (r && r.message));
        type($('#bser'), serial);
        $('[data-sel-add]').click();
        return waitFor('one added', function () { return selected() === 1; });
      }).then(function () {
        var sel = $('#bact'); sel.value = 'delete'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        return waitFor('reason box', function () { return $('#bval'); });
      }).then(function (v) {
        type(v, 'e-waste pickup');
        $('[data-bulk-preview]').click();
        return waitFor('the warranty note', function () { return $('#bwarr') && $('[data-bulk-run]'); });
      }).then(function (b) {
        check(/1 device still under warranty \(FXT67B1 until 2099-06-30\)/.test($('#bwarr').textContent), 'the preview note says: ' + $('#bwarr').textContent);
        check(/Under warranty until 2099-06-30/.test($('#bchange').textContent), 'the row does not say it');
        b.click();
        return waitFor('the question', function () { var m = $('.modal'); return m && /still under warranty/.test(m.textContent) && m.querySelector('#yes'); });
      }).then(function (yes) {
        check(yes.textContent === 'Delete anyway', 'the button says ' + yes.textContent);
        yes.click();
        return wait(10800).then(function () { return waitFor('done', function () { return selected() === 0 && !$('[data-bulk-run]'); }, 10000); });
      }).then(function () {
        var sel = $('#bact'); sel.value = 'room'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        return waitFor('room box', function () { return $('#bval'); });
      }).then(function () { return serial + ' deleted after "Delete anyway"; ' + toasts(); });
    }),
    step('Management: Bulk actions: a role change that takes a number past the school\'s range says so above the list and on the row (rule 65)', function () {
      var serial = 'FXRNG0001';
      var rangeOf = function (r) {
        return srv('schoolsState', []).then(function (st) {
          var list = st.schools;
          list.find(function (x) { return x.code === 'NPS'; }).ranges = { 'library loaner': r };
          return srv('saveSchools', [list]);
        });
      };
      return srvv('addDevice', { serial: serial, school: 'NPS', role: 'spare', model: 'Dell 3120' }).then(function (r) {
        check(r && r.ok, serial + ' was not added: ' + (r && r.message));
        return rangeOf({ from: '1', to: '1' }); // L1 is held at NPS: the next number goes past the range
      }).then(function () {
        type($('#bser'), serial);
        $('[data-sel-add]').click();
        return waitFor('one added', function () { return selected() === 1; });
      }).then(function () {
        var sel = $('#bact'); sel.value = 'role'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        return waitFor('role box', function () { return $('#bval') && $('#bval').tagName === 'SELECT' && $('#bval'); });
      }).then(function (v) {
        v.value = 'library loaner'; v.dispatchEvent(new Event('change', { bubbles: true }));
        $('[data-bulk-preview]').click();
        return waitFor('the range line', function () { return $('#brange') && $('[data-bulk-run]'); });
      }).then(function () {
        var said = $('#brange').textContent;
        check(/NPS library loaners run L1 to L1; L\d+ is \d+ beyond the end \(the range is unchanged\)/.test(said), 'the line above the list: ' + said);
        check($$('#bchange tbody .warn-t').some(function (e) { return /beyond the end/.test(e.textContent); }), 'the row does not say it');
        $('[data-sel-clear]').click();
        return waitFor('cleared', function () { return selected() === 0; }).then(function () {
          var sel = $('#bact'); sel.value = 'room'; sel.dispatchEvent(new Event('change', { bubbles: true }));
          return waitFor('room box', function () { return $('#bval') && $('#bval').tagName === 'INPUT'; });
        }).then(function () { return rangeOf({ from: '', to: '' }); }).then(function () {
          return srvv('deleteDevice', serial, 'e-waste: self-test', {});
        }).then(function () { return said.slice(0, 160); });
      });
    }),
    // 320 more NPS spares, imported here: an assigned device has no room (owner decision 2026-12-28), so a Change room run over all of NPS changes
    // only the devices that can hold one, fewer than 300. These devices are what the two runs below change.
    step('Management: Bulk actions: 320 devices (over 300) run in 2 runs; run 2 fails, so the rest stays selected', function () {
      var serials = [], n = 320;
      for (var i = 1; i <= n; i++) serials.push('FXBIG' + (10000 + i));
      var addAll = function () { // the Bulk page is drawn again when its list arrives: add the serials until they are all selected
        return waitFor('all ' + n + ' selected', function () {
          if (selected() !== n && $('#bser') && $('#bser').value === '') { type($('#bser'), serials.join(' ')); $('[data-sel-add]').click(); }
          return selected() === n && $('#bval');
        }, 20000);
      };
      var file = function (list) { return 'Serial,School,Role,Model\n' + list.map(function (x) { return x + ',NPS,spare,Dell Chromebook 3100'; }).join('\n'); };
      return srvv('runImport', file(serials.slice(0, 160)), 'devices', {}).then(function (r) { // an import takes 300 rows at most
        check(r && r.ok, 'the first 160 devices were not imported: ' + JSON.stringify(r).slice(0, 300));
        return srvv('runImport', file(serials.slice(160)), 'devices', {});
      }).then(function (r) {
        check(r && r.ok, 'the other 160 devices were not imported: ' + JSON.stringify(r).slice(0, 300));
        $('[data-tab=search]').click();
        $('[data-tab=management]').click();
        $('[data-mgmt=bulk]').click();
        return addAll();
      }).then(function () {
        check($$('[data-sel-rm]').length === 200 && /and \d+ more/.test($('#bsel').textContent), 'the list is not capped at 200 rows');
        type($('#bval'), 'B13');
        $('[data-bulk-preview]').click();
        return waitFor('run button', function () { return $('[data-bulk-run]'); });
      }).then(function (run) {
        check(run.textContent === 'Run on ' + n + ' devices in 2 runs', 'the run button says "' + run.textContent + '"');
        var restore = breakRunBulkPart(2);
        run.click();
        return wait(10800).then(function () { return waitFor('stopped', function () { return $('#bnote') && /^Stopped at run 2 of 2: Simulated outage\. Run 1 is done and has its own Undo in the Log; no copy after was made\.$/.test($('#bnote').textContent); }, 10000); })
          .then(function () { restore(); });
      }).then(function () {
        check(selected() === n - 300, 'the selection holds ' + selected() + ', expected ' + (n - 300) + ' (the devices of run 1 are out)');
        return 'stopped at run 2; ' + selected() + ' of ' + n + ' still selected';
      });
    }),
    step('Management: Bulk actions: add all 320 back and run all of it in 2 runs; the selection clears', function () {
      var serials = [], n = 320;
      for (var i = 1; i <= n; i++) serials.push('FXBIG' + (10000 + i));
      return waitFor('the serial box', function () { return $('#bser') && $('#bval'); }).then(function () {
        type($('#bser'), serials.join(' '));
        $('[data-sel-add]').click();
        return waitFor('all selected', function () { return selected() === n; }, 15000);
      }).then(function () {
        type($('#bval'), 'B14');
        $('[data-bulk-preview]').click();
        return waitFor('run button', function () { return $('[data-bulk-run]'); });
      }).then(function (run) {
        check(run.textContent === 'Run on ' + n + ' devices in 2 runs', 'the run button says "' + run.textContent + '"');
        run.click();
        return wait(10800).then(function () { return waitFor('both runs done', function () { return selected() === 0 && !$('[data-bulk-run]') && /Saved\. \d+ devices in 2 runs, each with its own Undo/.test(toasts()) && toasts(); }, 20000); });
      });
    }),
    step('Management: Bulk actions: the Log shows "(run 1 of 2)" and "(run 2 of 2)"', function () {
      $('[data-tab=log]').click();
      return waitFor('log box', function () { return $('#logq'); }).then(function (box) {
        type(box, 'B14');
        return waitFor('both runs in the Log', function () { // the Log is read again when the tab opens
          var t = $('main').textContent;
          return /Bulk: Change room \(run 1 of 2\)/.test(t) && /Bulk: Change room \(run 2 of 2\)/.test(t) && $$('main tbody tr').length;
        }, 15000);
      }).then(function (n) {
        $('[data-tab=management]').click(); // back, for the Management steps below
        return n + ' rows for "B14"';
      });
    }),
    // Google Admin catches up in the background (rule 90, T75): a big change saves at once, the bar at the top says how far Google Admin has got
    // and goes when the job has written everything. The preview has no trigger: a poll of the bar lets the job run once (server.js).
    step('Google Admin bar: a change to more devices than the setting allows saves at once, the bar says "0 of N written", and the page\'s own poll clears it once the job has written them (rule 90)', function () {
      // what the earlier Bulk runs left to write goes first, so the bar below counts only this run
      return srvv('catchUpGAdmin').then(function () {
        return waitFor('the bar to go', function () { return $('#gbar').hidden; }, 40000);
      }).then(function () {
        // 30 devices that can hold a room: an assigned device has none, so a room run would skip the students (owner decision 2026-12-28)
        return roomHolders(30);
      }).then(function (serials) {
        $('[data-tab=management]').click();
        $('[data-mgmt=bulk]').click();
        // the Bulk page is drawn again when its list arrives: add the serials until they are all selected
        return waitFor('30 selected', function () {
          if (selected() !== 30 && $('#bser') && $('#bser').value === '') { type($('#bser'), serials.join(' ')); $('[data-sel-add]').click(); }
          return selected() === 30 && $('#bval');
        }, 15000).then(function () {
          type($('#bval'), 'B15');
          $('[data-bulk-preview]').click();
          return waitFor('run button', function () { return $('[data-bulk-run]'); });
        });
      }).then(function (run) {
        run.click(); // a bulk run waits 10 seconds for "Click to undo" before it is sent
        return wait(10800).then(function () {
          return waitFor('the bar', function () { return !$('#gbar').hidden && /^Updating Google Admin: 0 of \d+ devices done/.test($('#gbtext').textContent) && $('#gbtext').textContent; }, 20000);
        });
      }).then(function (text) {
        check($('#gbar .meter'), 'no meter in the bar');
        return srvv('waitingWrites').then(function (l) {
          check(l.total > 25, 'only ' + l.total + ' writes wait');
          // the page polls no more often than every 10 seconds; the job has written everything by the first poll
          return waitFor('the bar to go', function () { return $('#gbar').hidden; }, 40000).then(function () { return text; });
        });
      }).then(function (text) {
        return srvv('status').then(function (st) {
          check(st.waiting === 0 && st.gadmin.queue.waiting === 0, st.waiting + ' devices still wait for Google Admin');
          return srvv('waitingWrites');
        }).then(function (l) {
          check(l.total === 0, l.total + ' writes still in the Waiting list');
          return 'bar: "' + text + '", then gone, nothing waits';
        });
      });
    }),
    step('Management: Status lists the waiting writes when approval is needed; Approve one, Approve all, then Reject all (rule 71)', function () {
      var serials;
      return srvv('saveDistrict', { needApproval: 'yes', liveFrom: '' }).then(function () {
        return roomHolders(30);
      }).then(function (list) {
        serials = list;
        return srvv('runBulk', 'room', 'B16', serials.join(' '));
      }).then(function (r) {
        check(r && r.ok && /Google Admin waits for an admin.s approval \(30 devices\)/.test(r.message), 'the run says: ' + (r && r.message));
        $('[data-tab=search]').click();
        $('[data-tab=management]').click(); // Management reads Status and the waiting list again when it opens
        $('[data-mgmt=status]').click();
        return waitFor('the list', function () { return $$('tr[data-wserial]').length === 30; }, 15000).catch(function (e) {
          throw new Error(e.message + ' [rows: ' + $$('tr[data-wserial]').length + '; main: ' + $('main').textContent.replace(/\s+/g, ' ').slice(0, 300) + ']');
        });
      }).then(function () {
        var text = $('main').textContent;
        check(/Writes need approval/.test(text) && /30 devices waiting/.test($('#wactions').textContent), 'the approval line or the count is missing');
        check($$('[data-approve]').length === 31 && $$('[data-reject]').length === 31, 'an Approve and a Reject for each device and one for all');
        check(/Needs approval/.test($('tr[data-wserial]').textContent), 'the row does not say it needs approval');
        check(/Room|notes|Notes/i.test($('tr[data-wserial]').textContent) || /Same as Google Admin now/.test($('tr[data-wserial]').textContent) || $('tr[data-wserial] .small'), 'the row shows no change');
        return waitFor('the bar says so', function () { return $('#gbtext') && /wait for an admin.s approval/.test($('#gbtext').textContent); }, 10000);
      }).then(function () {
        // the search finds one device among them and the count stays the whole queue; clearing it brings the 30 back
        var one = $('tr[data-wserial]').getAttribute('data-wserial');
        type($('#wsearch'), one);
        return waitFor('the search narrows the list', function () { return $$('tr[data-wserial]').length === 1 && /30 devices waiting in all/.test($('#wactions').textContent) && /1 match/.test($('#wactions').textContent); }, 10000);
      }).then(function () {
        type($('#wsearch'), '');
        return waitFor('the whole list again', function () { return $$('tr[data-wserial]').length === 30; }, 10000);
      }).then(function () {
        $('tr[data-wserial] [data-approve]').click();
        return waitFor('one approved', function () { return /1 device approved/.test(toasts()); }, 10000);
      }).then(function () {
        return srvv('waitingWrites');
      }).then(function (l) {
        check(l.total === 29 || l.devices.filter(function (d) { return d.approval === 'wait'; }).length === 29, '29 should still wait for approval, not ' + l.devices.filter(function (d) { return d.approval === 'wait'; }).length);
        return waitFor('the list again', function () { return $('#wapprove-all'); }, 10000);
      }).then(function (all) {
        all.click();
        return waitFor('all approved', function () { return /29 devices approved/.test(toasts()); }, 10000);
      }).then(function () {
        return waitFor('the bar to go', function () { return $('#gbar').hidden; }, 40000);
      }).then(function () {
        return srvv('waitingWrites');
      }).then(function (l) {
        check(l.total === 0, l.total + ' still wait after Approve all and the job');
        // Reject all: another 30 devices, never written
        return srvv('runBulk', 'room', 'B17', serials.join(' '));
      }).then(function () {
        $('[data-tab=search]').click();
        $('[data-tab=management]').click();
        $('[data-mgmt=status]').click();
        return waitFor('the list again', function () { return $$('tr[data-wserial]').length === 30 && $('#wreject-all'); }, 15000);
      }).then(function (b) {
        b.click();
        return waitFor('the question', function () { return $('.modal #ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('all rejected', function () { return /30 devices rejected/.test(toasts()) && $('#gbar').hidden && $('#wnone'); }, 15000);
      }).then(function () {
        return srvv('saveDistrict', { needApproval: 'no' });
      }).then(function () { return 'listed 30, approved 1 then 29, rejected 30'; });
    }),
    // Management → Rollover is the summer wizard (T62). What each step finds depends on the day the preview runs on
    // Management → Rollover is the summer wizard (T62). Step 0 is the school calendar (T76); the six steps are the others.
    // What each step finds depends on the day the preview runs on
    // (start it with --today 2027-09-02 to see the graduated class still in place), so these steps cover whatever is there.
    step('Management: Rollover is a six-step summer wizard: each step says what is expected, whether it is true now, and offers Done, by hand and Skip', function () {
      $('[data-mgmt=rollover]').click();
      return waitFor('six steps', function () { return six().length === 6 && six().every(function (s) { return s.querySelector('.chip') && s.querySelectorAll('[data-sum]').length >= 3 && s.querySelectorAll('li').length >= 1; }); }).then(function () {
        var titles = six().map(function (c) { return c.querySelector('h3').textContent; }).join('|');
        check(titles === 'Incoming class has its OU|Moved-up classes sit at their new school|Advance grades|Devices of the leaving classes become spares|Graduated class is cleared|Graduated accounts are suspended', 'the titles are ' + titles);
        check(!$('[data-roll-run]') && !$('[data-roll-preview]'), 'the old Dry run and Run buttons are gone');
        check(!$('[data-sum-bulk]'), 'the hand-off to Bulk actions is gone (the leaving-classes step replaces it)');
        check(/Summer \d{4}/.test($('main').textContent) && /Google Admin just now|nightly copy/.test($('main').textContent), 'the summer and where the OUs were read from are named');
        return six().map(function (s) { return s.querySelector('.chip').textContent; }).join(', ');
      });
    }),
    step('Management: Rollover: "I\u2019ll handle this by hand" and "Skip this year" stick, and are still there after leaving the tab and coming back', function () {
      $('[data-sum="graduatedClass:hand"]').click();
      return waitFor('by hand', function () { var p = $('[data-step=graduatedClass] .t-pick'); return p && /^I\u2019ll handle this by hand, /.test(p.textContent); }).then(function () {
        $('[data-sum="graduatedAccounts:skip"]').click();
        return waitFor('skipped', function () { var s = $('[data-step=graduatedAccounts]'); return s && s.classList.contains('skipped') && /Skip this year, /.test(s.querySelector('.t-pick').textContent); });
      }).then(function () {
        $('[data-mgmt=status]').click();
        return waitFor('left the wizard', function () { return !$('.sstep'); });
      }).then(function () {
        $('[data-mgmt=rollover]').click();
        return waitFor('back', function () { var a = $('[data-step=graduatedClass] .t-pick'), b = $('[data-step=graduatedAccounts]'); return a && /by hand/.test(a.textContent) && b && b.classList.contains('skipped'); });
      });
    }),
    step('Management: Rollover: Done re-reads Google Admin: it sticks on a step that is true now; a step that is not true says why and keeps the choice it had', function () {
      var chip = function (c) { return c.querySelector('.chip').textContent; };
      var cards = six();
      var yes = cards.filter(function (c) { return chip(c) === 'True now' && !c.querySelector('.t-pick'); })[0];
      var no = cards.filter(function (c) { return chip(c) === 'Not true yet'; })[0];
      var yesId = yes && yes.getAttribute('data-step'), noId = no && no.getAttribute('data-step');
      var pickBefore = no && (no.querySelector('.t-pick') || {}).textContent;
      var p = Promise.resolve();
      if (yes) p = p.then(function () {
        $('[data-step=' + yesId + '] [data-sum$=":done"]').click();
        return waitFor('Done stuck', function () { var t = $('[data-step=' + yesId + '] .t-pick'); return t && /^Done, /.test(t.textContent); });
      });
      if (no) p = p.then(function () {
        $('[data-step=' + noId + '] [data-sum$=":done"]').click(); // looked up again: the page was drawn anew after the first click
        return waitFor('Done refused', function () { var n = $('[data-step=' + noId + '] p.bad'); return n && /^Not done yet: /.test(n.textContent) && ((($('[data-step=' + noId + '] .t-pick') || {}).textContent) === pickBefore); });
      });
      return p.then(function () { return (yes ? 'Done stuck on ' + yesId : 'no unchosen step was true on this day') + '; ' + (no ? 'Done refused on ' + noId : 'every step true on this day'); });
    }),
    // T71 (rule 64): Advance grades and Devices of the leaving classes become spares. What they list depends on the day the
    // preview runs on (the preview's default day has no graduate who holds a device: start it with --today 2027-09-02 to see
    // them), so the first step covers whatever is there and the second runs only when a Run button is on offer.
    step('Management: Rollover: the two write steps list every device with what it becomes, show a Run button that waits for the end of summer, and keep Done, by hand and Skip', function () {
      var cards = ['advanceGrades', 'leavingSpares'].map(function (id) { return $('[data-step=' + id + ']'); });
      check(cards[0] && cards[1], 'a write step is missing');
      var over = /summer is over/.test($('main').textContent), said = [];
      cards.forEach(function (c) {
        var id = c.getAttribute('data-step'), run = c.querySelector('[data-sum-run]');
        check(c.querySelectorAll('[data-sum]').length >= 3, id + ': no Done, by hand and Skip');
        if (!run) { check(/True now|check yet/.test(c.querySelector('.chip').textContent), id + ': not true, but no Run button'); said.push(id + ' has nothing to run'); return; }
        var rows = c.querySelectorAll('tbody tr').length;
        check(rows >= 1 && c.querySelector('thead th'), id + ': no list to preview');
        check(/^(Turn \d+ devices? into spares|Write the new grade on \d+ devices?)/.test(run.textContent), id + ': the Run button says ' + run.textContent);
        check(run.disabled === !over, id + ': Run is ' + (run.disabled ? 'disabled' : 'enabled') + ' but summer is ' + (over ? 'over' : 'running'));
        if (!over) check(/runs after the quiet window ends/.test(c.textContent), id + ': it does not say when it runs');
        said.push(id + ': ' + rows + ' rows, ' + (run.disabled ? 'Run waits' : 'Run on offer'));
      });
      return said.join('; ');
    }),
    step('Management: Rollover: Run asks first and Cancel changes nothing; Run saves and empties the list, and the Log offers one Undo that brings the devices back', function () {
      var id = ['leavingSpares', 'advanceGrades'].filter(function (x) { var b = $('[data-step=' + x + '] [data-sum-run]'); return b && !b.disabled; })[0];
      if (!id) return 'no write step has devices to run on this day (start the preview with --today 2027-09-02 to see them)';
      var card = function () { return $('[data-step=' + id + ']'); };
      var count = function () { return card().querySelectorAll('tbody tr:not(.mute)').length; };
      var n0 = count();
      check(n0 > 0, 'no device in the list');
      card().querySelector('[data-sum-run]').click();
      return waitFor('the question', function () { var m = $('.modal'); return m && m.querySelector('#yes') && m; }).then(function (m) {
        check(/Undo/.test(m.textContent) && /copy of the master record/.test(m.textContent), 'the question does not say what happens: ' + m.textContent);
        m.querySelector('#no').click();
        return waitFor('closed', function () { return !$('.modal'); });
      }).then(function () {
        check(count() === n0, 'Cancel changed the list');
        card().querySelector('[data-sum-run]').click();
        return waitFor('the question again', function () { var m = $('.modal'); return m && m.querySelector('#yes') && m; });
      }).then(function (m) {
        m.querySelector('#yes').click();
        return waitFor('saved', function () { return /Saved\. \d+ devices?/.test(toasts()) && count() === 0; });
      }).then(function () {
        $('[data-tab=log]').click();
        return waitFor('log box', function () { return $('#logq'); });
      }).then(function (box) {
        type(box, 'Summer:'); // the Log is read again on the server for what is typed
        var mine = function () { return $$('[data-undo]').filter(function (b) { var tr = b.closest('tr'); return tr && /Summer: (Advance grades|Devices of the leaving classes)/.test(tr.textContent) && !/Undo: /.test(tr.textContent); })[0]; };
        return waitFor('the Undo of the run in the Log', mine);
      }).then(function (u) {
        u.click();
        return waitFor('undo preview', function () { var m = $('.modal'); return m && m.querySelector('#ok') && m; });
      }).then(function (m) {
        m.querySelector('#ok').click();
        return waitFor('undone', function () { return $('.modal') === null && /Saved/.test(toasts()); });
      }).then(function () {
        type($('#logq'), '');
        $('[data-tab=management]').click();
        return waitFor('management', function () { return $('[data-mgmt=rollover]'); });
      }).then(function (b) {
        b.click();
        return waitFor('the devices are back', function () { return $('[data-step=' + id + ']') && card().querySelectorAll('tbody tr:not(.mute)').length === n0; }).catch(function (e) {
          throw new Error(e.message + ' (the list has ' + (card() ? card().querySelectorAll('tbody tr:not(.mute)').length : 'no card') + ' of ' + n0 + ' devices; toasts: ' + toasts() + ')');
        });
      }).then(function () { return id + ': ' + n0 + ' devices run, then undone'; });
    }),
    step('Management: Rollover: a retained student is left out of step 6 and can be included again', function () {
      var open = $('[data-step=graduatedAccounts] [data-sum-open]');
      if (!open) return 'no graduated accounts on this day';
      open.click();
      return waitFor('the list', function () { return $('[data-sum-keep]'); }).then(function (k) {
        var n = $$('[data-sum-keep]').length;
        k.click();
        return waitFor('left out', function () { return $$('[data-sum-keep]').length === n - 1 && $$('[data-sum-back]').length === 1; }).then(function () {
          $('[data-sum-back]').click();
          return waitFor('included again', function () { return $$('[data-sum-keep]').length === n && !$('[data-sum-back]'); });
        });
      });
    }),
    // T76 (rule 92): step 0 of the summer checklist, "School calendar for next year": any technician may load or skip it.
    step('Management: Rollover: step 0 "School calendar for next year" comes first and is not one of the six; Skip this year sticks, and Clear puts it back', function () {
      $('[data-mgmt=rollover]').click();
      return waitFor('step 0', function () { return $('[data-step=calendar]'); }).then(function (c) {
        check($$('.sstep')[0] === c, 'step 0 is the first card');
        check(c.querySelector('.snum').textContent === '0' && c.querySelector('h3').textContent === 'School calendar for next year', 'its number and title');
        check(/Not true yet/.test(c.querySelector('.chip').textContent), 'no calendar is saved yet: not true yet');
        check(!c.querySelector('[data-sum]') && six().length === 6, 'it is not one of the six steps an admin ticks');
        $('[data-cal-skip=skip]').click();
        return waitFor('skipped', function () { var x = $('[data-step=calendar]'); return x && x.classList.contains('skipped') && /Skip this year, /.test(x.querySelector('.t-pick').textContent); });
      }).then(function () {
        $('[data-cal-skip=""]').click();
        return waitFor('cleared', function () { var x = $('[data-step=calendar]'); return x && !x.querySelector('.t-pick') && !x.classList.contains('skipped'); });
      });
    }),
    // Rule 92: a skipped step 0 is one Audit finding for the district, with a fix that opens the School calendar page; Clear ends it.
    step('Audit: a skipped school calendar step is one finding (counted in the Fix count, listed with the summer checks) with "Open the school calendar"; Clear removes it', function () {
      var fixTag = function () { var t = $('[data-tab=audit] .tag.fix'); return t ? Number(t.textContent) : 0; };
      var before;
      return srvv('auditList', '').then(function (a) {
        check(!a.findings.some(function (f) { return f.check === 'calendarSkipped'; }), 'an open (not skipped) step raises nothing');
        $('[data-tab=audit]').click();
        return waitFor('the Audit', function () { return $('[data-tab=audit].on') && $('#auditq') && $$('[data-af]').length; });
      }).then(function () {
        before = fixTag();
        $('[data-tab=management]').click();
        return waitFor('management', function () { return $('[data-mgmt=rollover]'); });
      }).then(function () {
        $('[data-mgmt=rollover]').click();
        return waitFor('step 0', function () { return $('[data-cal-skip=skip]'); });
      }).then(function () {
        $('[data-cal-skip=skip]').click();
        return waitFor('skipped', function () { var x = $('[data-step=calendar]'); return x && x.classList.contains('skipped'); });
      }).then(function () { return srvv('auditList', ''); }).then(function (a) {
        var f = a.findings.filter(function (x) { return x.check === 'calendarSkipped'; });
        check(f.length === 1 && f[0].level === 'fix', 'exactly one Fix finding for the district: ' + f.length);
        check(/^The school calendar step of the summer rollover was skipped\./.test(f[0].text) && /School-day counts use weekdays and the quiet window dates from District settings until a calendar is loaded/.test(f[0].text), f[0].text);
        check(f[0].fixes.length === 1 && f[0].fixes[0].label === 'Open the school calendar', 'one fix: open the calendar page');
        return srvv('auditList', 'NPS');
      }).then(function (a) {
        var f = a.findings.filter(function (x) { return x.check === 'calendarSkipped'; });
        check(f.length === 1 && !f[0].noSchool, 'one finding at a school too, not under "No school yet"');
        $('[data-tab=audit]').click();
        return waitFor('the finding', function () { return $('[data-af^="calendarSkipped:"] [data-fix]'); });
      }).then(function (btn) {
        check(fixTag() === before + 1, 'the Audit tab Fix count went up by one: ' + before + ' to ' + fixTag());
        check(/Open the school calendar/.test(btn.textContent), btn.textContent);
        btn.click();
        return waitFor('the calendar page', function () { return $('#calfile') && $('[data-step=calendar] [data-cal-skip=""]'); });
      }).then(function () {
        $('[data-step=calendar] [data-cal-skip=""]').click();
        return waitFor('cleared', function () { var x = $('[data-step=calendar]'); return x && !x.classList.contains('skipped'); });
      }).then(function () { return srvv('auditList', ''); }).then(function (a) {
        check(!a.findings.some(function (f) { return f.check === 'calendarSkipped'; }), 'Clear removes the finding');
      });
    }),
    // T76: the School calendar page, open to every technician.
    step('School calendar: a tab every technician sees; with nothing saved it says so and offers Choose file and a paste box', function () {
      return frameAs(OTHER, function (d) { return d.querySelector('[data-tab=calendar]'); }).then(function (f) {
        var seen = !!f.contentDocument.querySelector('[data-tab=calendar]') && !f.contentDocument.querySelector('[data-tab=management]');
        f.remove();
        check(seen, 'a technician who is not an admin sees the Calendar tab and no Management tab');
        return bootAs(ADMIN); // the preview signs in as whoever asked last
      }).then(function () {
        $('[data-tab=calendar]').click();
        return waitFor('the page', function () { return $('#calfile') && $('#caltext'); });
      }).then(function () {
        check(/No school calendar is saved yet/.test($('main').textContent), 'it says nothing is saved');
        check($('#calfile').getAttribute('accept') === '.csv,.txt', 'the file picker takes .csv and .txt');
        check(/Not true yet/.test($('[data-step=calendar] .chip').textContent), 'the summer step is on the page too');
      });
    }),
    step('School calendar: a file chosen in the browser (a whole copied answer) previews 180 school days, the month totals, the breaks, the skipped rows and the warnings, and Save is on offer', function () {
      chooseCalFile(CAL_ANSWER, 'school-calendar-2026-27.csv');
      return waitFor('the preview', function () { return $('#calprev [data-cal-save]') && !$('[data-cal-save]').disabled && $('#calprev'); }).then(function (p) {
        var t = p.textContent;
        check(/School year 2026-27/.test(t) && /180 school days/.test(t), 'school year and count: ' + t.slice(0, 160));
        check(/Sep 20 · Oct 21 · Nov 16 · Dec 16 · Jan 19 · Feb 15 · Mar 22 · Apr 17 · May 20 · Jun 14/.test(t), 'the month totals');
        check(/12 breaks found/.test(t) && /Thanksgiving recess/.test(t) && /Election Day \(staff PD\)/.test(t), 'the breaks');
        check(/Skipped 1 note row and 1 early-dismissal row/.test(t) || /Skipped 2 note rows and 1 early-dismissal row/.test(t), 'the skipped rows: ' + t);
        check(/Juneteenth/.test(t) && /ignored/.test(t) && /1 warning/.test(t), 'a warning about Juneteenth after the last day');
        check(/Reading stopped at line \d+ \(a blank line\)/.test(t), 'where reading stopped');
        check(/No calendar is saved for 2026-27 yet/.test(t), 'new, not an update');
        check($('#caltext').value.indexOf('1. NEEDS YOUR EYES') > 0, 'the paste box holds the whole text that was read');
        return 'file name shown: ' + (/school-calendar-2026-27\.csv/.test($('#calload').textContent));
      });
    }),
    step('School calendar: a broken file shows its errors and cannot be saved', function () {
      var box = $('#caltext');
      type(box, 'date,end,kind,name,school\n2026-09-01,,first-day,Start,\n2026-13-45,,no-school,Bad,\n2027-06-18,,last-day,End,XYZ\n');
      $('[data-cal-check]').click();
      return waitFor('errors', function () { var p = $('#calprev'); return p && /cannot be saved yet/.test(p.textContent) && p; }).then(function (p) {
        check(/Line 3: “2026-13-45” is not a date/.test(p.textContent) && /Line 4: the school “XYZ” is not one of/.test(p.textContent), p.textContent.slice(0, 200));
        check($('[data-cal-save]').disabled, 'Save is off');
      });
    }),
    step('School calendar: Save keeps the calendar (one Log line), "Show the calendar" lists it with today marked', function () {
      type($('#caltext'), CAL_ANSWER);
      $('[data-cal-check]').click();
      return waitFor('the preview', function () { var b = $('[data-cal-save]'); return b && !b.disabled; }).then(function () {
        $('[data-cal-save]').click();
        return waitFor('saved', function () { return /Saved the 2026-27 calendar: 180 school days, 12 breaks/.test(toasts()) && /School year 2026-27/.test($('main').textContent) && !$('[data-cal-save]'); });
      }).then(function () {
        check(/180 school days/.test($('main').textContent) && /Loaded by /.test($('main').textContent), 'the saved card');
        $('[data-cal-list]').click();
        return waitFor('the list', function () { return $('#callist [data-cal-today]'); });
      }).then(function () {
        check($$('#callist tbody tr').length >= 14, 'the rows are listed');
        check($$('#callist [data-cal-today]').length === 1, 'exactly one row marks today');
        return srvv('logList', 50, 'School calendar');
      }).then(function (r) {
        var mine = r.rows.filter(function (x) { return x.action === 'School calendar'; });
        check(mine.length === 1 && mine[0].field === 'school calendar' && /2026-27: 180 school days, 12 breaks/.test(mine[0]['new']), 'one Log line: ' + JSON.stringify(mine.map(function (x) { return x['new']; })));
        return mine[0]['new'];
      });
    }),
    step('School calendar: loading a changed file again shows what changed against the saved calendar, then replaces it (a second Log line)', function () {
      var changed = CAL_ANSWER.replace('2027-05-31,,no-school,Memorial Day,', '2027-04-30,,no-school,Teachers day,\n2027-05-31,,no-school,Memorial Day,');
      type($('#caltext'), changed);
      $('[data-cal-check]').click();
      return waitFor('the diff', function () { var p = $('#calprev'); return p && /Against the saved calendar/.test(p.textContent) && p; }).then(function (p) {
        check(/school days 180 → 179/.test(p.textContent) && /Added/.test(p.textContent) && /Teachers day/.test(p.textContent), p.textContent.slice(0, 300));
        $('[data-cal-save]').click();
        return waitFor('updated', function () { return /Updated the 2026-27 calendar: 179 school days/.test(toasts()); });
      }).then(function () { return srvv('logList', 50, 'School calendar'); }).then(function (r) {
        check(r.rows.filter(function (x) { return x.action === 'School calendar'; }).length === 2, 'two Log lines after two loads');
        check(/179 school days/.test($('main').textContent), 'the saved card says 179');
      });
    }),
    step('School calendar: the make-up days after the last day count as school days (the saved card names them and the last school day), and no snow-day list is left', function () {
      var t = $('main').textContent;
      check(/3 make-up days after the last day/.test(t) && /the last school day is Thu 2027-06-24/.test(t), t.slice(0, 300));
      check(!$('#calsnow') && !$('[data-cal-open]') && !/snow/i.test($('main').textContent), 'the assumed-snow-day card and its "It was a school day" button are gone');
      return srvv('calendarState', '').then(function (st) {
        var y = st.years[0];
        check(y.makeUpDays === 3 && y.end === '2027-06-24' && y.last === '2027-06-18', 'the year: ' + JSON.stringify([y.makeUpDays, y.end, y.last]));
        check(st.events.some(function (e) { return e.kind === 'make-up'; }) && !st.snow, 'the make-up row is listed and there is no snow section');
        $('[data-tab=management]').click();
        return waitFor('management', function () { return $('[data-mgmt=rollover]'); });
      }).then(function () { $('[data-mgmt=rollover]').click(); return waitFor('step 0 true now', function () { var c = $('[data-step=calendar] .chip'); return c && /True now/.test(c.textContent) && /plus 3 make-up days after the last day/.test($('[data-step=calendar]').textContent) && c; }); });
    }),
    // T82 (rule 86): each school has its own rollover: a picker, six steps per school, their own choices, the leaving-class rule on step 4.
    step('Management: Rollover: a picker with a button per school; the chosen school has its own six steps and the leaving-class rule is written on step 4', function () {
      $('[data-mgmt=rollover]').click();
      return waitFor('the picker', function () { return $$('[data-sum-school]').length === 3 && six().length === 6; }).then(function () {
        check($$('[data-sum-school]').map(function (b) { return b.getAttribute('data-sum-school'); }).join() === 'NES,NPS,NHS', 'a button per school that holds classes');
        check($$('[data-sum-school]').every(function (b) { return /open|all set/.test(b.textContent); }), 'each button says how many steps are open at that school');
        check($('[data-sum-school].on').getAttribute('data-sum-school') === 'NES' && /Summer rollover for NES/.test($('#sumschool').textContent), 'the first school is chosen');
        var rule = $('[data-step=leavingSpares] [data-rule=leavingSpares]');
        check(rule && /half or more of a class year.s devices sit at a different school than its students. OU says/.test(rule.textContent), 'step 4 states the rule: ' + (rule && rule.textContent));
        check(/calendar/i.test($('[data-step=calendar] h3').textContent) && $$('[data-step=calendar]').length === 1, 'step 0 is one card for every school');
        $('[data-sum-school=NHS]').click();
        return waitFor('NHS', function () { return /Summer rollover for NHS/.test(($('#sumschool') || {}).textContent) && $('[data-sum-school=NHS].on') && six().length === 6; }, 15000).catch(function (e) {
          throw new Error(e.message + ' (heading: ' + (($('#sumschool') || {}).textContent || 'none') + '; steps: ' + six().length + '; bar: ' + (($('#gbar') || {}).hidden ? 'hidden' : 'shown') + ')');
        });
      }).then(function () {
        check($$('[data-step=calendar]').length === 1, 'step 0 is still there');
        check(/at NHS/.test($('#sumsum').textContent), 'the open count names the school: ' + $('#sumsum').textContent);
        return six().length + ' steps at NHS';
      });
    }),
    step('Management: Rollover: Skip and by hand are kept per school: a choice at NHS is not a choice at NES', function () {
      check($('[data-sum-school=NHS].on'), 'NHS is chosen');
      check(!$('[data-step=graduatedClass]').classList.contains('skipped'), 'NHS starts with no skip');
      $('[data-sum="graduatedClass:skip"]').click();
      return waitFor('skipped at NHS', function () { var c = $('[data-step=graduatedClass]'); return c && c.classList.contains('skipped'); }).then(function () {
        $('[data-sum-school=NES]').click();
        return waitFor('NES', function () { return /Summer rollover for NES/.test(($('#sumschool') || {}).textContent) && $('[data-sum-school=NES].on') && six().length === 6; });
      }).then(function () {
        var c = $('[data-step=graduatedClass]');
        check(!c.classList.contains('skipped'), 'NES did not inherit the skip');
        $('[data-sum-school=NHS]').click();
        return waitFor('NHS again', function () { var c2 = $('[data-step=graduatedClass]'); return /Summer rollover for NHS/.test(($('#sumschool') || {}).textContent) && c2 && c2.classList.contains('skipped'); });
      }).then(function () {
        $('[data-sum="graduatedClass:"]').click(); // Clear my choice
        return waitFor('cleared', function () { var c = $('[data-step=graduatedClass]'); return c && !c.classList.contains('skipped') && !c.querySelector('.t-pick'); });
      }).then(function () {
        $('[data-sum-school=NES]').click(); // leave the first school chosen, as the other steps expect
        return waitFor('NES chosen', function () { return $('[data-sum-school=NES].on') && six().length === 6 && /Summer rollover for NES/.test($('#sumschool').textContent); });
      }).then(function () { return srvv('logList', 50, 'Summer checklist'); }).then(function (r) {
        var mine = r.rows.filter(function (x) { return x.action === 'Summer checklist' && /Graduated class is cleared \(\d{4}-\d\d, NHS\)/.test(x['new']); });
        check(mine.length >= 2, 'the Log names the school: ' + JSON.stringify(r.rows.slice(0, 3).map(function (x) { return x['new']; })));
        return mine.length + ' Log lines name NHS';
      });
    }),
    step('Management: Audit flags lists the 62 checks', function () {
      $('[data-mgmt=flags]').click();
      return waitFor('flags', function () { return $$('[data-flag-on]').length === 62; }).then(function () {
        check(/Class year in two schools/.test($$('main tbody tr')[0].textContent), 'the first check is not "Class year in two schools": ' + $$('main tbody tr')[0].textContent.slice(0, 80));
      });
    }),
    step('Management: Audit flags refuses N of 0, previews turning a check off, saves, then Default puts it back', function () {
      var idleRow = function () { return $$('main tbody tr').filter(function (r) { return r.querySelector('[data-flag-n]') && r.textContent.indexOf('Assigned device idle') >= 0; })[0]; };
      var row = idleRow();
      row.querySelector('[data-flag-n]').value = '0';
      $('[data-flags-save]').click();
      return waitFor('refused', function () { return /from 1 to 365/.test(toasts()); }).then(function () {
        $('[data-flags-discard]').click();
        return waitFor('discarded', function () { var r = idleRow(); return r && r.querySelector('[data-flag-n]').value !== '0' && r; });
      }).then(function (r) {
        r.querySelector('[data-flag-on]').checked = false;
        $('[data-flags-save]').click();
        return waitFor('preview', function () { var m = $('.modal'); return m && /findings in all/.test(m.textContent) && m; });
      }).then(function (m) {
        var said = m.querySelector('h2').textContent;
        m.querySelector('#ok').click();
        return waitFor('saved', function () { var r = idleRow(); return /Audit flags saved/.test(toasts()) && r && !r.querySelector('[data-flag-on]').checked && said; });
      }).then(function (said) {
        idleRow().querySelector('[data-flag-default]').click();
        $('[data-flags-save]').click();
        return waitFor('preview again', function () { var m = $('.modal'); return m && m.querySelector('#ok'); }).then(function (ok) {
          ok.click();
          return waitFor('back on', function () { var r = idleRow(); return r && r.querySelector('[data-flag-on]').checked && !r.querySelector('[data-flag-default]') && said; });
        });
      });
    }),
    step('Search marks: a check turned off in Management leaves no mark on the row; turning it back on brings the mark back', function () {
      var label = 'Spare in PDQ: deliberate?';
      var flagRow = function () { return $$('main tbody tr').filter(function (r) { return r.querySelector('[data-flag-on]') && r.textContent.indexOf(label) >= 0; })[0]; };
      var saveFlags = function () {
        $$('.toast').forEach(function (t) { t.remove(); });
        $('[data-flags-save]').click();
        return waitFor('preview', function () { var m = $('.modal'); return m && m.querySelector('#ok'); }).then(function (ok) {
          ok.click();
          return waitFor('saved', function () { return /Audit flags saved/.test(toasts()); });
        });
      };
      var titlesOn = function (serial) { // the Search tab (every group, nothing typed), then one serial, once the Audit's list is back
        $('[data-tab=search]').click();
        $('[data-group=all]').click();
        type($('#q'), '');
        return waitFor('rows', function () { return $$('#results tbody tr').length > 50; }).then(function () {
          return waitFor('marks', function () { return $$('#results .lvl.mk').length; }, 20000);
        }).then(function () {
          type($('#q'), serial);
          var t = $$('#results tbody tr .lvl.mk').map(function (m) { return m.title; });
          type($('#q'), '');
          return t;
        });
      };
      var openFlags = function () {
        $('[data-tab=management]').click();
        return waitFor('flags table', function () { return flagRow(); });
      };
      flagRow().querySelector('[data-flag-on]').checked = false;
      return saveFlags().then(function () { return titlesOn('FX8JMV8'); }).then(function (t) {
        check(t.length === 1 && /^Laptop still has its factory name:/.test(t[0]), 'with the check off, FX8JMV8 should keep only its factory-name mark: ' + t.join(' | '));
        return openFlags();
      }).then(function (row) {
        row.querySelector('[data-flag-default]').click();
        return saveFlags();
      }).then(function () { return titlesOn('FX8JMV8'); }).then(function (t) {
        check(t.length === 2 && t[0].indexOf(label) === 0, 'with the check back on, FX8JMV8 should have both marks: ' + t.join(' | '));
        return openFlags();
      }).then(function () { return 'off: 1 mark; on again: 2 marks'; });
    }),
    step('Management: Models types a month for the Flex model with no Google date', function () {
      $('[data-mgmt=models]').click();
      return waitFor('models', function () { return $('input[data-model]'); }).then(function () {
        var row = $$('main tbody tr').filter(function (r) { return /Latitude 3410/.test(r.textContent); })[0];
        var box = row.querySelector('input[data-model]');
        box.value = '2028-12';
        $('[data-models-save]').click();
        return waitFor('confirm', function () { var m = $('.modal'); return m && /Latitude 3410 \(\d+ devices\): none → 2028-12/.test(m.textContent) && m.querySelector('#yes'); });
      }).then(function (yes) {
        yes.click();
        return waitFor('saved', function () {
          var r = $$('main tbody tr').filter(function (x) { return /Latitude 3410/.test(x.textContent); })[0];
          return /Saved 1 auto update date/.test(document.body.textContent) && r && /Typed in/.test(r.textContent) && r.textContent.replace(/\s+/g, ' ').slice(0, 80);
        });
      });
    }),
    step('Management: Archive refuses -1 copies, previews the subfolder change, saves, then Archive now lists the copy', function () {
      $('[data-mgmt=archive]').click();
      return waitFor('archive', function () { return $('#ar-folder'); }).then(function (box) {
        box.value = 'Selftest archive';
        $('#ar-keep').value = '-1';
        $('[data-ar-save]').click();
        return waitFor('refused', function () { return /Copies kept is a whole number/.test(toasts()); });
      }).then(function () {
        $('#ar-keep').value = '8';
        $('[data-ar-save]').click();
        return waitFor('preview', function () { var m = $('.modal'); return m && /Folder/.test(m.textContent) && /Selftest archive/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('saved', function () { return /Saved/.test(toasts()) && $('#ar-folder') && $('#ar-folder').value === 'Selftest archive'; });
      }).then(function () {
        $('[data-ar-now]').click();
        return waitFor('copy listed', function () { var m = /Inventory \d{4}-\d\d-\d\d \d{4}/.exec($('main').textContent); return m && m[0]; });
      });
    }),
    step('Management: Archive: Remove old Log rows previews 4 rows, copies first, removes them, and the Log says so', function () {
      $('[data-mgmt=archive]').click();
      return waitFor('trim section', function () { return $('#lt-years') && $('[data-lt-preview]'); }).then(function () {
        check($('#lt-years').value === '6', 'the default is ' + $('#lt-years').value + ' years (rule 16: 6)');
        check(/6 years to start with/.test($('#lt-years').parentNode.textContent), 'the box does not say 6 years is the start');
        $('#lt-years').value = '100'; // nothing is that old
        $('[data-lt-preview]').click();
        return waitFor('nothing to remove', function () { var m = $('.modal'); return m && /Nothing to remove/.test(m.textContent) && m.querySelector('#no'); });
      }).then(function (no) {
        no.click();
        $('#lt-years').value = '6';
        $('[data-lt-preview]').click();
        return waitFor('preview', function () { var m = $('.modal'); return m && /Remove 4 Log rows\?/.test(m.textContent) && /2012-03-01/.test(m.textContent) && /cannot be undone/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('removed', function () { return /Removed 4 Log rows older than/.test(toasts()) && /before Log trim/.test($('main').textContent) && toasts(); }, 15000);
      }).then(function () {
        $('[data-tab=log]').click();
        return waitFor('log box', function () { return $('#logq'); }).then(function (box) {
          type(box, 'FXOLD00');
          return waitFor('old rows gone', function () { return /^0 of /.test($('#logcount').textContent); });
        }).then(function () {
          type($('#logq'), 'remove old log rows');
          return waitFor('the trim entry', function () { return /Remove old Log rows/.test($('main').textContent) && /4 rows older than/.test($('main').textContent) && $$('main tbody tr').length; });
        });
      }).then(function () {
        $('[data-tab=management]').click();
        $('[data-mgmt=status]').click();
        return waitFor('size card', function () { var c = $('#logsize'); return c && /The Log holds/.test(c.textContent) && /of Google's 20 million cells/.test(c.textContent) && c.textContent.replace(/\s+/g, ' '); });
      });
    }),
    step('Management: Exports saves a file in the exports folder instead of downloading', function () {
      $('[data-mgmt=exports]').click();
      return waitFor('table button', function () { return $('[data-export-table=Devices]'); }).then(function (b) {
        check($('[data-export-table=Former_People]') && /Former users/.test($('[data-export-table=Former_People]').closest('tr').textContent), 'no Former users export button (T48)');
        b.click();
        return waitFor('dialog', function () { return $('.modal input[name=exto][value=drive]') && $('.modal #ai'); });
      }).then(function () {
        $('.modal input[name=exto][value=drive]').click();
        $('.modal #ai').click();
        return waitFor('saved', function () { return /rows saved as gansett-devices-ai-safe-[\d-]+\.csv in tech-inventory-exports-ai-safe\. You can open it in Drive\./.test(toasts()) && toasts(); });
      });
    }),
    step('Management: Exports starts open to every technician (rule 78), says where saved files go, confirms who loses full files when an admin limits them, then saves and puts it back', function () {
      $('[data-mgmt=exports]').click();
      return waitFor('exports', function () { return $('[data-exports-save]') && $('[data-hashkey]'); }).then(function () {
        check($('input[name=fx][value=technicians]').checked && /\(default\)/.test($('input[name=fx][value=technicians]').parentNode.textContent), 'technicians is not the default');
        check(/outside the master record/.test($('main').textContent) && /stays until someone trashes it/.test($('main').textContent), 'the page does not say where saved files go');
        $('input[name=fx][value=admins]').click();
        $('[data-exports-save]').click();
        return waitFor('confirm', function () { var m = $('.modal'); return m && /technicians? who (is|are) not an admin loses?/.test(m.textContent) && m.querySelector('#yes'); });
      }).then(function (yes) {
        var drawn = $('[data-exports-save]');
        yes.click();
        return waitFor('saved and drawn again', function () { var r = $('input[name=fx][value=admins]'); return $('[data-exports-save]') && $('[data-exports-save]') !== drawn && r && r.checked; });
      }).then(function () {
        $('input[name=fx][value=technicians]').click();
        $('[data-exports-save]').click();
        return waitFor('confirm', function () { var m = $('.modal'); return m && /technicians? who (is|are) not an admin gains?/.test(m.textContent) && m.querySelector('#yes'); });
      }).then(function (yes) {
        var drawn = $('[data-exports-save]');
        yes.click();
        return waitFor('saved and drawn again', function () { var r = $('input[name=fx][value=technicians]'); return $('[data-exports-save]') && $('[data-exports-save]') !== drawn && r && r.checked; });
      });
    }),
    step('Management: District refuses 0 digits, previews 7-digit student numbers, saves, then Sample puts 6 back', function () {
      $('[data-mgmt=district]').click();
      var box = function () { return $('[data-district="1"]'); };
      var save = function () {
        $('[data-district-save]').click();
        return waitFor('preview', function () { var m = $('.modal'); return m && /Student number digits/.test(m.textContent) && m.querySelector('#ok'); });
      };
      return waitFor('district', box).then(function () {
        box().value = '0';
        $('[data-district-save]').click();
        return waitFor('refused', function () { return /Student number digits is a number of digits from 1 to 20/.test(toasts()); });
      }).then(function () {
        box().value = '7';
        return save();
      }).then(function (ok) {
        if (!/Student numbers of another length: 0 → \d+/.test($('.modal').textContent)) throw new Error('no count of numbers that would stop fitting');
        ok.click();
        return waitFor('saved 7', function () { return /Saved/.test(toasts()) && box() && box().value === '7' && $('[data-district-default="1"]'); });
      }).then(function (link) {
        link.click();
        if (box().value !== '6') throw new Error('Sample did not put 6 back');
        return save();
      }).then(function (ok) {
        ok.click();
        return waitFor('saved 6', function () { return box() && box().value === '6' && !$('[data-district-default="1"]'); });
      }).then(function () { return /The tab is empty/.test($('main').textContent) ? 'sample values' : 'District tab'; });
    }),
    step('Management: Schools has a button per school; NPS shows its fake role OUs and a usage grid, CO has no grid', function () {
      $('[data-mgmt=schools]').click();
      return waitFor('school buttons', function () { return $$('[data-school-pick]').length === 5; }).then(function () {
        var names = $$('[data-school-pick]').map(function (b) { return b.textContent; }).join(' ');
        check(names === 'NES NPS NHS CO OOD', 'buttons: ' + names);
        check($('[data-school-add]'), 'no Add a school button');
        var box = function (f) { return $('[data-school-f="' + f + '"]'); };
        $('[data-school-pick=NPS]').click();
        check(box('role:spare').value === '/NPS/Students/Spares' && box('role:kiosk').value === '/NPS/Students/Kiosks', 'NPS role OUs: ' + box('role:spare').value + ', ' + box('role:kiosk').value);
        check(box('studentOu').value === '/NPS/Students/<class year>', 'NPS student pattern: ' + box('studentOu').value);
        check($$('[data-school-usage]').length > 0, 'no usage grid at NPS');
        $('[data-school-pick=CO]').click();
        check(!$$('[data-school-usage]').length, 'CO has a usage grid');
        $('[data-school-pick=NES]').click();
        check(box('role:spare').value === '', 'NES spare OU is not blank: ' + box('role:spare').value);
        return names;
      });
    }),
    step('Management: Schools: Check the OUs now reads Google Admin\u2019s OU list: the F1 OUs are found, a typo in the NPS spare OU is named in words, and Discard brings the saved value back', function () {
      $('[data-school-pick=NPS]').click();
      var box = function () { return $('[data-school-f="role:spare"]'); };
      var saved = box().value;
      check(/^\/NPS\//.test(saved), 'NPS spare OU: ' + saved);
      $('[data-schools-check]').click();
      return waitFor('every OU found', function () { var r = $('#ouchecknow'); return r && r.textContent; }).then(function (t0) {
        check(!/is not an OU in Google Admin/.test(t0), 'the F1 OUs were not all found: ' + t0.slice(0, 200));
        type(box(), saved + '-TYPO');
        $('[data-schools-check]').click();
        return waitFor('the typo named', function () { var r = $('#ouchecknow'); return r && /not an OU in Google Admin|does not exist|not in Google Admin/.test(r.textContent) && r.textContent; });
      }).then(function (t) {
        check(t.indexOf(saved + '-TYPO') >= 0, 'the answer does not name the OU: ' + t.slice(0, 200));
        check(!/undefined|NaN/.test(t), 'undefined in the answer: ' + t.slice(0, 200));
        $('[data-schools-discard]').click();
        return waitFor('discarded', function () { return box() && box().value === saved; });
      });
    }),
    step('Management: Schools refuses an OU with no leading slash, previews a new NHS Repair Loaner OU, saves it, then Default puts it back to blank', function () {
      $('[data-school-pick=NHS]').click();
      var box = function () { return $('[data-school-f="role:repair loaner"]'); };
      check(box().value === '', 'NHS repair loaner OU is not blank: ' + box().value);
      type(box(), 'Repairs');
      $('[data-schools-save]').click();
      return waitFor('refused', function () { return /is an OU path in Google Admin such as \/Parent\/Child/.test(toasts()); }).then(function () {
        type(box(), '/NHS/Students/Repairs');
        check($('#mgstate').textContent === 'Not saved yet', 'the Save bar says: ' + $('#mgstate').textContent);
        $('[data-schools-save]').click();
        return waitFor('preview', function () { var m = $('.modal'); return m && /Save 1 school setting\?/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        check(/NHS repair loaner OU/.test($('.modal').textContent), 'the preview does not name the setting: ' + $('.modal').textContent);
        ok.click();
        return waitFor('saved', function () { return $('#mgstate') && $('#mgstate').textContent === 'All changes saved' && box() && box().value === '/NHS/Students/Repairs' && $('[data-school-dflt="role:repair loaner"]'); });
      }).then(function (d) {
        d.click();
        check(box().value === '', 'Default did not blank the box');
        $('[data-schools-save]').click();
        return waitFor('preview back', function () { var m = $('.modal'); return m && /NHS repair loaner OU/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('blank again', function () { return box() && box().value === '' && !$('[data-school-dflt="role:repair loaner"]') && $('#mgstate').textContent === 'All changes saved'; });
      });
    }),
    step('Management: Schools usage grid: Kiosk Unused at NPS switched on previews one setting, saves it, and Default puts it back', function () {
      $('[data-school-pick=NPS]').click();
      var sw = function () { return $('[data-school-usage="unused:kiosk"]'); };
      check(!sw().checked, 'Unused for kiosks starts on');
      sw().checked = true;
      sw().dispatchEvent(new Event('change', { bubbles: true }));
      check($('[data-school-usage-dflt="unused:kiosk"]'), 'no Default button beside the changed switch');
      $('[data-schools-save]').click();
      return waitFor('preview', function () { var m = $('.modal'); return m && /Save 1 school setting\?/.test(m.textContent) && /NPS kiosk Unused/.test(m.textContent) && m.querySelector('#ok'); }).then(function (ok) {
        ok.click();
        return waitFor('saved', function () { return $('#mgstate').textContent === 'All changes saved' && sw() && sw().checked; });
      }).then(function () {
        $('[data-school-usage-dflt="unused:kiosk"]').click();
        check(!sw().checked, 'Default did not switch it off');
        $('[data-schools-save]').click();
        return waitFor('preview back', function () { var m = $('.modal'); return m && /NPS kiosk Unused/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('off again', function () { return $('#mgstate').textContent === 'All changes saved' && sw() && !sw().checked && !$('[data-school-usage-dflt="unused:kiosk"]'); });
      });
    }),
    step('Management: Schools number ranges (T72): NPS lab stations S1 to S24 previews one setting and names S9 as missing, saves it, a half-filled range is refused, and blank boxes clear it', function () {
      $('[data-school-pick=NPS]').click();
      var rb = function (which) { return $('[data-school-range="lab station|' + which + '"]'); };
      check(rb('from') && rb('to') && $$('[data-school-range]').length === 6, 'the three roles have a first and last box: ' + $$('[data-school-range]').length);
      check(rb('from').value === '' && rb('to').value === '', 'NPS lab station range starts blank');
      type(rb('from'), '1');
      $('[data-schools-save]').click();
      return waitFor('half range refused', function () { return /NPS lab station: give both the first and the last number/.test(toasts()); }).then(function () {
        type(rb('to'), '24');
        check($('#mgstate').textContent === 'Not saved yet', 'the Save bar says: ' + $('#mgstate').textContent);
        $('[data-schools-save]').click();
        return waitFor('preview', function () { var m = $('.modal'); return m && /Save 1 school setting\?/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        var t = $('.modal').textContent;
        check(/NPS lab station number range/.test(t) && /S1 to S24/.test(t) && /S9/.test(t) && /Missing numbers/.test(t), 'the preview: ' + t);
        ok.click();
        return waitFor('saved', function () { return $('#mgstate').textContent === 'All changes saved' && rb('from') && rb('from').value === '1' && rb('to').value === '24'; });
      }).then(function () {
        type(rb('from'), '');
        type(rb('to'), '');
        $('[data-schools-save]').click();
        return waitFor('preview back', function () { var m = $('.modal'); return m && /NPS lab station number range/.test(m.textContent) && /no range/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('blank again', function () { return $('#mgstate').textContent === 'All changes saved' && rb('from') && rb('from').value === '' && rb('to').value === ''; });
      });
    }),
    // T70 (rule 63): a school's IIQ location name, hostname prefix and Transition OU are boxes on its page; a prefix another school
    // has is refused; a saved change shows in the preview and Default puts it back.
    step('Management: Schools shows the IIQ location name, hostname prefix and Transition OU of NPS, refuses a prefix NES has, saves a new IIQ location name and Default puts it back', function () {
      $('[data-school-pick=NPS]').click();
      var box = function (f) { return $('[data-school-f="' + f + '"]'); };
      check(box('iiqLocation') && box('hostPrefix') && box('transitionOu'), 'a box is missing');
      check(box('hostPrefix').value === 'NPS' && box('transitionOu').value === '/NPS/Students/Transition', 'NPS prefix and Transition OU: ' + box('hostPrefix').value + ', ' + box('transitionOu').value);
      type(box('hostPrefix'), 'NES');
      $('[data-schools-save]').click();
      return waitFor('refused', function () { return /prefix .*NES/i.test(toasts()); }).then(function () {
        type(box('hostPrefix'), 'NPS');
        type(box('iiqLocation'), 'Middle school (renamed)');
        $('[data-schools-save]').click();
        return waitFor('preview', function () { var m = $('.modal'); return m && /Save 1 school setting\?/.test(m.textContent) && /NPS IIQ location name/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('saved', function () { return $('#mgstate').textContent === 'All changes saved' && box('iiqLocation').value === 'Middle school (renamed)' && $('[data-school-dflt="iiqLocation"]'); });
      }).then(function (d) {
        d.click();
        check(box('iiqLocation').value === 'Middle school', 'Default did not put the name back: ' + box('iiqLocation').value);
        $('[data-schools-save]').click();
        return waitFor('preview back', function () { var m = $('.modal'); return m && /NPS IIQ location name/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('back', function () { return $('#mgstate').textContent === 'All changes saved' && box('iiqLocation').value === 'Middle school'; });
      });
    }),
    step('Management: Schools adds TMP (code checked), saves it into the school picker, retires the empty school again, and refuses to retire NPS', function () {
      var chips = function () { return $$('[data-school-pick]').map(function (b) { return b.textContent; }).join(' '); };
      var inPicker = function () { return $$('#school option').some(function (o) { return o.value === 'TMP'; }); };
      $('[data-school-add]').click();
      return waitFor('add box', function () { return $('#nscode'); }).then(function (c) {
        c.value = 'x'; $('#nsname').value = 'Temp school';
        $('#ok').click();
        check(/2 to 8 capital letters or digits/.test($('#nserr').textContent), 'a bad code was accepted: ' + $('#nserr').textContent);
        c.value = 'tmp';
        $('#ok').click();
        return waitFor('TMP chip', function () { return /TMP \(new\)/.test(chips()) && !$('.modal'); });
      }).then(function () {
        check($('[data-school-f=studentOu]').value === '/TMP/Students/<class year>', 'the student pattern is ' + $('[data-school-f=studentOu]').value);
        $('[data-schools-save]').click();
        return waitFor('create preview', function () { var m = $('.modal'); return m && /TMP school/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('TMP saved', function () { return /TMP( |$)/.test(chips()) && !/\(new\)/.test(chips()) && inPicker(); });
      }).then(function () {
        $('[data-school-pick=TMP]').click();
        $('[data-school-retire]').click();
        return waitFor('retire confirm', function () { var m = $('.modal'); return m && /Retire TMP\?/.test(m.textContent) && m.querySelector('#yes'); });
      }).then(function (yes) {
        yes.click();
        return waitFor('TMP dropped', function () { return !/TMP/.test(chips()); });
      }).then(function () {
        $('[data-schools-save]').click();
        return waitFor('retire preview', function () { var m = $('.modal'); return m && /TMP school/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('TMP gone', function () { return !inPicker() && !/TMP/.test(chips()) && $('#mgstate').textContent === 'All changes saved'; });
      }).then(function () {
        $('[data-school-pick=NPS]').click();
        $('[data-school-retire]').click();
        return waitFor('holds list', function () { return $('.modal #holds'); });
      }).then(function () {
        var m = $('.modal'), said = $('#holds').textContent;
        check(/\d+ devices? in inventory/.test(said), 'devices are not counted: ' + said);
        check(/Bulk actions/.test(m.textContent) && /Technicians/.test(m.textContent), 'no hint where to move them');
        m.querySelector('#no').click();
        return said;
      });
    }),
    // T73 (rule 68): a school that holds only deleted devices is retired by naming the school they go to.
    step('Management: Schools: retiring a school that holds only deleted devices asks which school they go to, the preview says they move, and Save moves them with the old school kept in the history (T73, rule 68)', function () {
      var call = function (fn) {
        var a = Array.prototype.slice.call(arguments, 1);
        return new Promise(function (ok, bad) { var r = window.google.script.run.withSuccessHandler(ok).withFailureHandler(function (e) { bad(new Error(e.message || e)); }); r[fn].apply(r, a); });
      };
      var chips = function () { return $$('[data-school-pick]').map(function (b) { return b.textContent; }).join(' '); };
      return call('schoolsState').then(function (st) {
        return call('saveSchools', st.schools.map(function (x) { return { code: x.code, name: x.name }; }).concat([{ code: 'TWO', name: 'Second temp school' }]));
      }).then(function () { return call('addDevice', { serial: 'FXTWO0001', school: 'TWO', role: 'spare', model: 'Chromebook 3110' }); })
        .then(function () { return call('deleteDevice', 'FXTWO0001', 'e-waste: cracked screen', {}); })
        .then(function () {
          $('[data-tab=audit]').click();
          return waitFor('audit table', function () { return $('table[data-gt-id=audit]'); });
        }).then(function () { return openManagement('schools'); })
        .then(function () { return waitFor('TWO chip', function () { return /TWO/.test(chips()); }); })
        .then(function () {
          $('[data-school-pick=TWO]').click();
          $('[data-school-retire]').click();
          return waitFor('the question', function () { return $('.modal #delq'); });
        }).then(function () {
          var m = $('.modal'), opts = $$('#delto option').map(function (o) { return o.value; });
          check(/1 deleted device/.test($('#delq').textContent) && /history keeps/.test($('#delq').textContent), 'the question: ' + $('#delq').textContent);
          check(opts.indexOf('TWO') < 0 && opts.indexOf('NES') >= 0 && opts.length === 5, 'the school choices: ' + opts.join(' '));
          $('#delto').value = 'NES';
          m.querySelector('#ok').click();
          return waitFor('TWO dropped', function () { return !/TWO/.test(chips()) && !$('.modal'); });
        }).then(function () {
          $('[data-schools-save]').click();
          return waitFor('retire preview', function () { var m = $('.modal'); return m && /TWO school/.test(m.textContent) && /1 deleted device of TWO move to NES/.test(m.textContent) && m.querySelector('#ok'); });
        }).then(function (ok) {
          ok.click();
          return waitFor('TWO gone', function () { return !/TWO/.test(chips()) && $('#mgstate').textContent === 'All changes saved'; });
        }).then(function () { return call('devicePage', 'FXTWO0001'); }).then(function (d) {
          check(d.record.school === 'NES' && d.deleted && /Was at TWO \(school retired; its deleted devices moved to NES\)/.test(d.deleted.lastKnown), 'the device page: ' + JSON.stringify(d.deleted) + ' ' + d.record.school);
          return d.record.school;
        });
    }),
    step('Audit: a finding with no school shows under every school in a "No school yet" group with a Set school… fix; setting the school moves it to that school (T73)', function () {
      var kept = ($('#school') || {}).value || 'All';
      // Rule 6: the tool saves no device without a school, so these two are rows someone blanked in the Sheet by hand.
      return fake('deviceByHand', { tab: 'Devices', serial: 'FXD59KT', patch: { school: '' } }).then(function () {
        return fake('deviceByHand', { tab: 'Devices', serial: 'FXPNSM6', patch: { school: '' } });
      }).then(function () {
        $('[data-tab=audit]').click();
        return waitFor('audit table', function () { return $('table[data-gt-id=audit]'); });
      }).then(function () {
        type($('#auditq'), ''); // an earlier step left a serial in the Audit's search box
        chooseSchool('NES');
        return waitFor('the group', function () { return $('#noschool') && $('table[data-gt-id=audit-noschool] tr[data-af]'); }, 30000);
      }).then(function () {
        var rows = $$('table[data-gt-id=audit-noschool] tr[data-af]');
        check(/No school yet/.test($('#noschool').textContent) && rows.length >= 3, 'the group: ' + $('#noschool').textContent + ' with ' + rows.length + ' rows');
        check(!$$('table[data-gt-id=audit] tr[data-af]').some(function (r) { return /^(recordOnly|incomplete):/.test(r.getAttribute('data-af')); }), 'a no-school finding is also in the school\'s own list');
        var rec = $('table[data-gt-id=audit-noschool] tr[data-af="recordOnly:FXD59KT"]');
        check(rec && $$('button[data-fix]', rec).some(function (b) { return b.textContent === 'Set school…'; }), 'recordOnly:FXD59KT has no Set school…');
        $$('button[data-fix]', rec).filter(function (b) { return b.textContent === 'Set school…'; })[0].click();
        return waitFor('school box', function () { return $('#fv-school'); });
      }).then(function (sel) {
        check(!$('#fv-role') && !$('#fv-room') && !$('#fv-serial'), 'the dialog asks for more than the school');
        sel.value = 'NES';
        $('.modal #ok').click();
        return waitFor('fix pending', function () { return $('table[data-gt-id=audit-noschool] tr[data-af="recordOnly:FXD59KT"] .btn.pending') || /School set/.test(toasts()); });
      }).then(function () {
        return waitFor('moved to NES own list', function () { return $('table[data-gt-id=audit] tr[data-af="recordOnly:FXD59KT"]') && !$('table[data-gt-id=audit-noschool] tr[data-af="recordOnly:FXD59KT"]'); }, 15000);
      }).then(function () {
        chooseSchool('NHS');
        return waitFor('NHS list', function () { return !$('table[data-gt-id=audit] tr[data-af="recordOnly:FXD59KT"]') && $('table[data-gt-id=audit-noschool] tr[data-af]'); }, 30000);
      }).then(function () {
        chooseSchool(kept);
        return 'under NES then NHS';
      });
    }),
    // T63 (ADR-0005 rule 53): equipment is school and room; a typed Wi-Fi MAC asks Meraki and offers its name. The fake Meraki
    // knows 02:f1:ee:00:00:01 as NPS-LIB-PRINTER-01 and :02 as ActivPanel-112 (fixtures/CASES.md, meraki-equipment).
    step('Equipment: Add equipment… needs a serial and a room; a typed MAC asks Meraki and fills the Name box; a name typed by hand is offered, never overwritten; an unknown MAC is only said', function () {
      $('[data-tab=search]').click();
      chooseSchool('NPS');
      var say = function () { return $('#eq-meraki').textContent; };
      var mac = function (v) { type($('#eq-mac'), v); };
      return waitFor('Add equipment button', function () { return $('[data-equip-add]'); }).then(function (b) {
        b.click();
        return waitFor('the form', function () { return $('#eq-serial') && $('#eq-school') && $('#eq-room') && $('#eq-mac') && $('#eq-name'); });
      }).then(function () {
        check($('#eq-school').value === 'NPS', 'the school should start as the one being worked on: ' + $('#eq-school').value);
        $('.modal #ok').click();
        check($('#eq-serial') && /serial/i.test(toasts()), 'a blank serial should be refused: ' + toasts());
        type($('#eq-serial'), 'fxprn0001');
        $('.modal #ok').click();
        check($('#eq-serial') && /room/i.test(toasts()), 'a blank room should be refused: ' + toasts());
        type($('#eq-room'), '112');
        mac('02-F1-EE-00-00-01');
        return waitFor('Meraki name filled in', function () { return $('#eq-name').value === 'NPS-LIB-PRINTER-01'; });
      }).then(function () {
        check(/Meraki names it/.test(say()) && /Hewlett Packard/.test(say()) && /NPS network/.test(say()), 'the line under the MAC: ' + say());
        mac('02:f1:ee:00:00:02'); // the box still holds what Meraki filled in, so the next name replaces it
        return waitFor('second name', function () { return $('#eq-name').value === 'ActivPanel-112'; });
      }).then(function () {
        type($('#eq-name'), 'Gym panel'); // the technician's own name
        mac('02:f1:ee:00:00:01');
        return waitFor('an offer', function () { return $('#eq-use'); });
      }).then(function (use) {
        check($('#eq-name').value === 'Gym panel', 'a name typed by hand was overwritten: ' + $('#eq-name').value);
        check(/NPS-LIB-PRINTER-01/.test(say()), 'the offer should name it: ' + say());
        use.click();
        check($('#eq-name').value === 'NPS-LIB-PRINTER-01', 'Use that name did not fill the box');
        mac('02:f1:00:00:00:99');
        return waitFor('not seen', function () { return /has not seen this MAC/.test(say()); });
      }).then(function () {
        check($('#eq-name').value === 'NPS-LIB-PRINTER-01', 'the name changed when Meraki had nothing to offer');
        mac('02:f1:ee:00:00:03');
        return waitFor('no name', function () { return /no name for it/.test(say()); });
      }).then(function () {
        mac('02:f1:ee:00:00:01');
        return waitFor('name again', function () { return /Meraki names it/.test(say()); });
      }).then(function () {
        type($('#eq-model'), 'HP LaserJet M404');
        $('.modal #ok').click();
        return waitFor('the new device page', function () { return $('.serial-big') && $('.serial-big').textContent === 'FXPRN0001' && $('#devName'); });
      }).then(function () {
        check(dd('Room') && /^112/.test(dd('Room')), 'room: ' + dd('Room'));
        check($('#devName').textContent === 'NPS-LIB-PRINTER-01', 'name: ' + $('#devName').textContent);
        check(dd('Record MAC') === '02:f1:ee:00:00:01', 'MAC: ' + dd('Record MAC'));
        return waitFor('Meraki lookup on the Network card', function () { return /Last seen:/.test(document.body.textContent) && /Hewlett Packard|NPS-AP/.test(document.body.textContent); }, 10000);
      }).then(function () { return 'FXPRN0001 added with room 112, its MAC and the name Meraki gave'; });
    }),
    step('Equipment: Edit equipment… shows what is saved, refuses an empty room, and a change to the name alone writes one field', function () {
      return waitFor('Edit equipment button', function () { return $('[data-equip-edit]'); }).then(function (b) {
        b.click();
        return waitFor('the form', function () { return $('#eq-room') && !$('#eq-serial'); });
      }).then(function () {
        check($('#eq-room').value === '112' && $('#eq-mac').value === '02:f1:ee:00:00:01' && $('#eq-name').value === 'NPS-LIB-PRINTER-01' && $('#eq-model').value === 'HP LaserJet M404' && $('#eq-school').value === 'NPS', 'the form does not show the record');
        check(/^Edit equipment FXPRN0001/.test($('.modal h2').textContent), 'title: ' + $('.modal h2').textContent);
        type($('#eq-room'), '  ');
        $('.modal #ok').click();
        check($('#eq-room') && /room/i.test(toasts()), 'an empty room should be refused: ' + toasts());
        type($('#eq-room'), '112');
        $('.modal #ok').click();
        return waitFor('nothing changed', function () { return !$('.modal-back') && /Nothing changed/.test(toasts()); });
      }).then(function () {
        $('[data-equip-edit]').click();
        return waitFor('the form again', function () { return $('#eq-name'); });
      }).then(function () {
        type($('#eq-name'), 'Library printer');
        $('.modal #ok').click();
        return waitFor('the new name', function () { return $('#devName') && $('#devName').textContent === 'Library printer'; });
      }).then(function () {
        return waitFor('Edit name in the device Log', function () { return /Edit name/.test(($('.plog-in') || {}).textContent || ''); }, 10000);
      }).then(function () { return 'room refused empty, a name-only edit is one "Edit name" change in the Log'; });
    }),
    step('Equipment: Search finds the device by its name, and the Equipment group has a Name column', function () {
      if ($('[data-back]')) $('[data-back]').click(); else $('[data-tab=search]').click();
      return waitFor('search box', function () { return $('#q'); }).then(function () {
        chooseSchool('NPS');
        $('[data-group=equipment]').click();
        type($('#q'), 'library printer');
        return waitFor('the equipment row', function () { return $('#results tbody tr[data-device="FXPRN0001"]'); });
      }).then(function (row) {
        var heads = $$('#results th').map(function (t) { return t.textContent; }).join('|');
        check(/Name/.test(heads), 'the columns: ' + heads);
        check(/Library printer/.test(row.textContent), 'the row does not show the name: ' + row.textContent);
        type($('#q'), '');
        $('[data-group=laptops]').click();
        return 'FXPRN0001 found by "library printer"; columns ' + heads;
      });
    }),
    step('Device page of an assigned Windows laptop says to move its Active Directory OU by hand', function () {
      $('[data-tab=search]').click();
      chooseSchool('NPS');
      return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; }).then(function () {
        $('[data-group=laptops]').click();
        type($('#q'), 'FX7DWGD');
        return waitFor('one row', function () { return $$('#results tbody tr').length === 1; });
      }).then(function () {
        key($('#q'), 'Enter');
        return waitFor('device page', function () { return $('.serial-big') && $('.serial-big').textContent === 'FX7DWGD' && $('#adOu'); });
      }).then(function (row) {
        var said = row.textContent;
        check(/Move this device's Active Directory OU by hand: assigned at NPS/.test(said), 'the page says: ' + said);
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); }).then(function () { type($('#q'), ''); return said; });
      });
    }),
    step('Search: Filtered out lists what the school and group buttons leave out (another school, another group), greyed, under the list; Enter opens a lone one', function () {
      var laptop = '';
      $('[data-tab=search]').click();
      chooseSchool('NPS');
      return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; }).then(function () {
        $('[data-group=laptops]').click();
        type($('#q'), 'FXAQMQL'); // a laptop at NHS
        check(!$$('#results tbody tr').length, 'an NHS laptop is in the NPS list');
        check($('#foLoad') || $('#foGroup'), 'neither the "Filtered out…" line nor the group shows');
        return waitFor('Filtered out group', function () { return $('#foGroup'); }, 15000);
      }).then(function () {
        var row = $('#fo tr[data-device="FXAQMQL"]');
        check(row && /NHS/.test(row.textContent) && /Laptops/.test(row.textContent), 'FXAQMQL is not listed with its school and group: ' + (row ? row.textContent : 'no row'));
        check(Number(getComputedStyle(row.querySelector('td')).opacity) < 1, 'the row is not greyed');
        check(/\(1\)/.test($('#foGroup').textContent) && !$('#foLoad'), 'group heading: ' + $('#foGroup').textContent);
        key($('#q'), 'Enter');
        return waitFor('FXAQMQL page', function () { return $('.serial-big') && $('.serial-big').textContent === 'FXAQMQL' && $('[data-a=delete]'); });
      }).then(function () {
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function () {
        type($('#q'), '');
        return waitFor('NPS laptops', function () { return $$('#results tbody tr').length > 50; });
      }).then(function () {
        laptop = $$('#results tbody tr[data-device]').pop().getAttribute('data-device');
        $('[data-group=kiosks]').click();
        type($('#q'), laptop); // an NPS laptop, with Kiosks picked
        return waitFor('Filtered out group', function () { return $('#fo tr[data-device="' + laptop + '"]'); }, 15000);
      }).then(function () {
        check(!$$('#results tbody tr').length, 'a laptop is in the Kiosks list');
        type($('#q'), 'zzqq-nothing');
        return waitFor('nothing', function () { return $('#nodev') && !$('#foGroup') && !$('#deletedGroup') && !$('#foLoad'); });
      }).then(function () {
        $('[data-group=laptops]').click();
        type($('#q'), '');
        return 'NHS laptop FXAQMQL and NPS laptop ' + laptop + ' under Kiosks: both under Filtered out';
      });
    }),
    step('Search: a match a saved column filter hides is listed under Filtered out, and "No device matches." does not show beside the column-filter note (rule 22)', function () {
      var serial;
      $('[data-tab=search]').click();
      chooseSchool('NPS');
      $('[data-group=laptops]').click();
      type($('#q'), '');
      return waitFor('NPS laptops', function () { return $$('#results tbody tr[data-device]').length > 5; }).then(function () {
        serial = $$('#results tbody tr[data-device]')[0].getAttribute('data-device');
        return funnelText('search-laptops', 'status', 'zzz');
      }).then(function () {
        check(/The column filters hide every device/.test($('#results').textContent), 'the funnel did not hide every device');
        type($('#q'), serial);
        return waitFor('the match under Filtered out', function () { return $('#fo tr[data-device="' + serial + '"]'); }, 15000);
      }).then(function () {
        check(!$('#nodev') && !/No device matches/.test($('#fo').textContent), 'No device matches. is shown beside a Filtered out match');
        check(/column filters/.test($('#fo').textContent), 'the group does not say column filters leave matches out: ' + $('#fo').textContent.slice(0, 200));
        key($('#q'), 'Enter');
        return waitFor('the device page', function () { return $('.serial-big') && $('.serial-big').textContent === serial; });
      }).then(function () {
        $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function () {
        type($('#q'), '');
        chooseSchool('All');
        chooseSchool('NPS'); // a school pick clears the column filters again (rule 34)
        return waitFor('the filter gone', function () { return !filtersOn('search-laptops') && $$('#results tbody tr[data-device]').length > 5; });
      }).then(function () { return serial + ' hidden by a status filter: found under Filtered out, opens with Enter'; });
    }),
    step('Look-up box on a user page and a device page: suggestions drop straight below the box; Enter opens the one match', function () {
      type($('#q'), 'albon');
      key($('#q'), 'Enter');
      return waitFor('user page', function () { return $('#look') && $('[data-ua=assignmore]'); }).then(function () {
        var box = $('#look');
        box.focus();
        type(box, 'FXAQMQL');
        return waitFor('suggestions', function () { return $('#ac [data-ac]'); }, 15000);
      }).then(function () {
        var b = $('#look').getBoundingClientRect(), l = $('#ac .sugg').getBoundingClientRect();
        check(Math.abs(l.left - b.left) < 2 && l.top >= b.bottom - 1 && l.top - b.bottom < 12, 'the list is not under the box: box ' + [b.left, b.bottom] + ', list ' + [l.left, l.top]);
        check($('#ac .on') && /FXAQMQL[\s\S]*Enter/.test($('#ac .on').textContent), 'the one match is not marked Enter: ' + $('#ac').textContent);
        key($('#look'), 'Enter');
        return waitFor('FXAQMQL page', function () { return $('.serial-big') && $('.serial-big').textContent === 'FXAQMQL'; });
      }).then(function () {
        type($('#look'), 'albon');
        return waitFor('suggestions on the device page', function () { return $('#ac [data-ac]'); });
      }).then(function () {
        var b = $('#look').getBoundingClientRect(), l = $('#ac .sugg').getBoundingClientRect();
        check(Math.abs(l.left - b.left) < 2 && l.top >= b.bottom - 1 && l.top - b.bottom < 12, 'device page: the list is not under the box');
        key($('#look'), 'Escape');
        check(!$('#ac').textContent, 'Escape left the list open');
        return 'list at the box\'s bottom-left';
      });
    }),
    step('User page from a link', function () {
      $('[data-tab=search]').click();
      type($('#q'), '');
      return waitFor('rows', function () { return $$('#results tbody tr').length; }).then(function () {
        type($('#q'), 'albon');
        $('.person-chip').click();
        return waitFor('user page', function () { return $('[data-ua=assignmore]'); });
      }).then(function () { return $$('[data-ua=swapout]').length + ' device(s)'; });
    }),
    step('School pick (header select, on the Log): clears every column filter on Search (every group), Audit and Log; sort and column order stay (T50, rule 34)', function () {
      $('[data-tab=search]').click();
      chooseSchool('NPS');
      type($('#q'), '');
      return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; }).then(function () {
        $('[data-group=laptops]').click();
        return funnelText('search-laptops', 'model', 'zzz');
      }).then(function () {
        check($('#results .mute') && /The column filters hide every device/.test($('#results').textContent), 'the filter hid nothing');
        $('table[data-gt-id=search-laptops] [data-gs=lastActive]').click();
        dragColumn('search-laptops', 'lastActive', 'status');
        check(headerOrder('search-laptops') === 'serial,lastActive,status,model,school', 'column order after the drag: ' + headerOrder('search-laptops'));
        $('[data-group=kiosks]').click();
        return funnelText('search-kiosks', 'model', 'zzz');
      }).then(function () {
        $('[data-tab=audit]').click();
        return waitFor('audit table', function () { return $('table[data-gt-id=audit]'); });
      }).then(function () { return funnelText('audit', 'finding', 'zzz'); }).then(function () {
        $('[data-tab=log]').click();
        return waitFor('log table', function () { return $('table[data-gt-id=log]'); });
      }).then(function () { return funnelText('log', 'tech', 'zzz'); }).then(function () {
        check(filtersOn('log') === 1 && $('#school'), 'the Log has no filter on, or no header school box');
        chooseSchool('All'); // the header's box: the Search page keeps its own in its search row
        return waitFor('log redrawn', function () { return $('table[data-gt-id=log]') && !filtersOn('log') && $('table[data-gt-id=log] tbody tr.tx'); });
      }).then(function () {
        $('[data-tab=audit]').click();
        return waitFor('audit reloaded', function () { return $('table[data-gt-id=audit] tbody tr[data-af]'); });
      }).then(function () {
        check(!filtersOn('audit'), 'Audit kept its filter');
        $('[data-tab=search]').click();
        return waitFor('all rows', function () { return $('table[data-gt-id=search-kiosks]') && !filtersOn('search-kiosks') && $$('#results tbody tr').length > 5; });
      }).then(function () {
        $('[data-group=laptops]').click();
        check($('table[data-gt-id=search-laptops] tbody tr[data-device]'), 'Laptops still shows no device: its filter survived');
        check(!filtersOn('search-laptops'), 'Laptops kept its filter');
        check(headerOrder('search-laptops') === 'serial,lastActive,status,model,school', 'the school pick reset the column order: ' + headerOrder('search-laptops'));
        check($('table[data-gt-id=search-laptops] th[data-gk=lastActive] .ga'), 'the school pick cleared the sort');
        return 'Log, Audit, Laptops and Kiosks cleared; order and sort kept';
      });
    }),
    step('School pick (Search row select): clears the filters of the group in view and of Audit; the "filters hide every device" state cannot outlive it (T50, rule 34)', function () {
      check(!$('#school') || $('#school').closest('.va-search'), 'the header still has a school box on the Search page');
      return funnelText('search-laptops', 'status', 'zzz').then(function () {
        check(/The column filters hide every device/.test($('#results').textContent), 'a text no status holds did not hide every device');
        $('[data-tab=audit]').click();
        return waitFor('audit table', function () { return $('table[data-gt-id=audit]'); });
      }).then(function () { return funnelText('audit', 'type', 'zzz'); }).then(function () {
        $('[data-tab=search]').click();
        return waitFor('search row', function () { return $('.va-search #school') && /The column filters hide every device/.test($('#results').textContent); });
      }).then(function () {
        chooseSchool('NPS');
        return waitFor('NPS rows', function () { return $$('#results tbody tr[data-device]').length > 50 && !filtersOn('search-laptops'); });
      }).then(function () {
        check(!/The column filters hide every device/.test($('#results').textContent), 'still "The column filters hide every device."');
        $('[data-tab=audit]').click();
        return waitFor('audit', function () { return $('table[data-gt-id=audit] tbody tr[data-af]'); });
      }).then(function () {
        check(!filtersOn('audit'), 'Audit kept its filter');
        $('[data-tab=search]').click();
        return 'cleared from the Search row too';
      });
    }),
    step('Search tab from a device page and from a user page goes back to the main search, with the last search, group and filters kept (T52, rule 35)', function () {
      var mainSearch = function (what) {
        check($('#q') && !$('#look') && !$('.serial-big'), what + ': the main search page is not showing');
        check($('#q').value === 'gasly', what + ': the search box holds "' + $('#q').value + '"');
        check($('[data-group=all]').classList.contains('on'), what + ': the group button changed');
        check(filtersOn('search-all') === 1, what + ': the column filter was lost');
        check($$('#results tbody tr[data-device]').length >= 1, what + ': the last search shows no result');
      };
      $('[data-tab=search]').click();
      chooseSchool('NPS');
      $('[data-group=all]').click();
      type($('#q'), 'gasly');
      return waitFor('gasly rows', function () { return $$('#results tbody tr[data-device]').length >= 1; }).then(function () {
        return funnelText('search-all', 'status', 'gasly');
      }).then(function () {
        $('#results tbody tr[data-device]').click();
        return waitFor('device page', function () { return $('.serial-big') && $('#look'); });
      }).then(function () {
        $('[data-tab=search]').click();
        mainSearch('from a device page');
        $('.person-chip').click();
        return waitFor('user page', function () { return $('[data-ua=assignmore]'); });
      }).then(function () {
        $('[data-tab=search]').click();
        mainSearch('from a user page');
        return 'query, group and filter kept both times';
      });
    }),
    step('A late answer never reopens a page: a serial looked up from Search (Enter) that answers after the technician clicked another tab (T52)', function () {
      var slow = slowCalls(['devicePage'], 1500, { FXLATE0001: 'FXVM0SD' });
      var wasQ = $('#q').value;
      type($('#q'), 'FXLATE0001');
      return waitFor('nothing matches', function () { return $('#nodev') && !$('#foLoad'); }, 15000).then(function () {
        key($('#q'), 'Enter'); // nothing in any list: the page asks the server (elsewhere)
        check(slow.started() === 1, 'Enter did not ask the server: ' + slow.started() + ' call(s)');
        $('[data-tab=audit]').click();
        return waitFor('the late answer', function () { return slow.done() === 1; }, 5000);
      }).then(function () { return wait(300); }).then(function () {
        slow.restore();
        check($('table[data-gt-id=audit]') || $('#auditq'), 'the late answer pulled the technician off the Audit');
        check(!$('.serial-big'), 'the late answer opened a device page');
        $('[data-tab=search]').click();
        check($('#q') && !$('.serial-big'), 'Search tab: not the main page');
        type($('#q'), wasQ);
        return 'Audit stayed, then Search was the main page';
      });
    }),
    step('A late answer from the look-up box (a failed lookup) neither opens a page nor overwrites the last search (T52)', function () {
      var slow;
      type($('#q'), 'gasly');
      return waitFor('gasly row', function () { return $$('#results tbody tr[data-device]').length >= 1; }).then(function () {
        $('#results tbody tr[data-device]').click();
        return waitFor('device page', function () { return $('.serial-big') && $('#look'); });
      }).then(function () {
        slow = slowCalls(['devicePage'], 1500);
        var box = $('#look'); box.focus(); type(box, 'FXLATE0002');
        key(box, 'Enter'); // not in any list: the page asks the server, which does not know it
        check(slow.started() === 1, 'Enter did not ask the server');
        $('[data-tab=search]').click();
        return waitFor('the late answer', function () { return slow.done() === 1; }, 5000);
      }).then(function () { return wait(300); }).then(function () {
        slow.restore();
        check($('#q') && !$('#look') && !$('.serial-big'), 'the main search page is not showing');
        check($('#q').value === 'gasly', 'the late failure overwrote the last search: "' + $('#q').value + '"');
        $('[data-greset=search-all]').click();
        type($('#q'), '');
        $('[data-group=laptops]').click();
        return 'last search kept';
      });
    }),
    step('Technician settings are kept in the master record: school, group, last search, column order, sort and filters reach the server a moment after each change, and a page opened in another browser comes up the same (T51, rule 33)', function () {
      var saved, kiosks = 'serial,ou,status,room,model,lastActive';
      $('[data-tab=search]').click();
      type($('#q'), '');
      chooseSchool('All');
      $('[data-group=kiosks]').click();
      return waitFor('kiosk rows', function () { return $('table[data-gt-id=search-kiosks] tbody tr[data-device]'); }).then(function () {
        $('table[data-gt-id=search-kiosks] [data-gs=room]').click();
        dragColumn('search-kiosks', 'ou', 'status');
        check(headerOrder('search-kiosks') === kiosks, 'column order after the drag: ' + headerOrder('search-kiosks'));
        return funnelText('search-kiosks', 'model', 'zzz');
      }).then(function () {
        type($('#q'), 'asus');
        return wait(2200); // the page waits 1.5 s after the last change before it saves
      }).then(function () { return bootAs(ADMIN); }).then(function (b) {
        saved = b.prefs;
        check(saved.school === 'All' && saved.group === 'kiosks' && saved.search === 'asus', 'school, group or search not saved: ' + JSON.stringify([saved.school, saved.group, saved.search]));
        check(saved.colorder && saved.colorder['search-kiosks'].join(',') === kiosks, 'column order not saved: ' + JSON.stringify(saved.colorder));
        check(JSON.stringify(saved.sort['search-kiosks']) === '[{"k":"room","dir":1}]', 'sort not saved: ' + JSON.stringify(saved.sort));
        check(JSON.stringify(saved.filters['search-kiosks']) === '{"ex":{},"txt":{"model":"zzz"}}', 'filters not saved: ' + JSON.stringify(saved.filters));
        return bootAs(OTHER);
      }).then(function (b) {
        check(b.tech.email === OTHER && JSON.stringify(b.prefs) === '{}', 'a second technician got ' + JSON.stringify(b.prefs) + ' from the first one\'s settings');
        return fetch('/run/savePrefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([{ school: 'NPS', filters: { audit: { ex: {}, txt: { finding: 'idle' } } } }]) }).then(function (r) { return r.json(); });
      }).then(function (r) {
        check(r.ok && r.value.saved.length === 2, 'the second technician could not save: ' + JSON.stringify(r));
        return bootAs(ADMIN);
      }).then(function (b) {
        check(JSON.stringify(b.prefs) === JSON.stringify(saved), 'the second technician\'s save reached the admin: ' + JSON.stringify(b.prefs));
        return frameAs(ADMIN, function (d) { return d.querySelector('table[data-gt-id=search-kiosks]'); });
      }).then(function (f) {
        var d = f.contentDocument, order = Array.prototype.map.call(d.querySelectorAll('table[data-gt-id=search-kiosks] th[data-gk]'), function (t) { return t.getAttribute('data-gk'); }).join(',');
        var out = [d.getElementById('q').value, d.querySelector('[data-group=kiosks]').classList.contains('on'), d.querySelector('.va-search #school').value,
          order, !!d.querySelector('table[data-gt-id=search-kiosks] th[data-gk=room] .ga'), !!d.querySelector('table[data-gt-id=search-kiosks] [data-gf=model].on')];
        f.remove();
        check(out[0] === 'asus' && out[1] && out[2] === 'All' && out[3] === kiosks && out[4] && out[5], 'the page in another browser came up as ' + JSON.stringify(out));
        // back to how the other steps expect it
        $('[data-greset=search-kiosks]').click();
        dragColumn('search-kiosks', 'ou', 'model');
        type($('#q'), '');
        chooseSchool('NPS');
        $('[data-group=laptops]').click();
        return wait(1800);
      }).then(function () { return bootAs(ADMIN); }).then(function (b) {
        check(b.prefs.school === 'NPS' && b.prefs.group === 'laptops' && b.prefs.search === '' && !b.prefs.filters['search-kiosks'] && !b.prefs.sort['search-kiosks'], 'putting it back did not reach the server: ' + JSON.stringify(b.prefs));
        return 'saved, isolated from the second technician, and restored in a second page';
      });
    }),
    step('A column order kept in this browser before T51 goes with the technician once, then the browser keeps nothing (T51)', function () {
      localStorage.setItem('gti-colorder', JSON.stringify({ 'search-laptops': ['serial', 'model', 'status', 'lastActive', 'school'] }));
      return frameAs(OTHER, function (d) { return d.querySelector('table[data-gt-id=search-laptops]'); }).then(function (f) {
        var d = f.contentDocument, order = Array.prototype.map.call(d.querySelectorAll('table[data-gt-id=search-laptops] th[data-gk]'), function (t) { return t.getAttribute('data-gk'); }).join(',');
        check(order === 'serial,model,status,lastActive,school', 'the old order was not applied: ' + order);
        return wait(2200).then(function () { f.remove(); }); // the frame stays until its page has saved
      }).then(function () { return bootAs(OTHER); }).then(function (b) {
        check(b.prefs.colorder && b.prefs.colorder['search-laptops'].join(',') === 'serial,model,status,lastActive,school', 'the old order did not reach the master record: ' + JSON.stringify(b.prefs.colorder));
        check(localStorage.getItem('gti-colorder') === null, 'the browser still holds the old order');
        return bootAs(ADMIN);
      }).then(function (b) {
        check(b.tech.email === ADMIN && !(b.prefs.colorder && b.prefs.colorder['search-laptops'] && b.prefs.colorder['search-laptops'].join(',') === 'serial,model,status,lastActive,school'), 'the old order reached the admin');
        return 'moved to the master record, removed here';
      });
    }),
    // T68 (ADR-0005 rule 54): the steps below add devices and change numbers, so they come last.
    step('Undo: when putting something back would break a rule the preview lists every reason in plain words and offers no Undo button (T68; the whole Undo is refused)', function () {
      var tx = {};
      return srv('setNumber', ['FXW6W40', 'L2', { move: true }]).then(function (r) {
        check(r.ok, 'number move: ' + r.message);
        tx.move = r.txId;
        return srv('setNumber', ['FXW6W40', 'L30']);
      }).then(function () { return srv('setNumber', ['FXRQDPC', 'L2']); }).then(function () {
        return srv('addDevice', [{ serial: 'FXSELF68', school: 'NPS', role: 'spare' }]);
      }).then(function () { return srv('editDevice', ['FXSELF68', { room: '101' }]); }).then(function (r) {
        tx.room = r.txId;
        return srv('setRole', ['FXSELF68', 'kiosk', '']);
      }).then(function () { return srv('addDevice', [{ serial: 'FXSELF69', school: 'NPS', role: 'spare' }]); }).then(function () {
        return srv('deleteDevice', ['FXSELF69', 'other: self-test']);
      }).then(function (r) {
        tx.del1 = r.txId;
        return srv('undeleteDevice', ['FXSELF69']);
      }).then(function () { return srv('deleteDevice', ['FXSELF69', 'other: self-test again']); }).then(function () {
        return openUndo('FXZVAF1', tx.move);
      }).then(function () {
        var s = $('.modal [data-refused] [data-why=number]');
        check(s && /FXZVAF1 would get the number L2 back, but FXRQDPC holds it now/.test(s.textContent) && /Fix first/.test(s.textContent), 'the number is not named: ' + $('.modal').textContent.slice(0, 300));
        check(/This cannot be undone yet/.test($('.modal [data-refused]').textContent), 'the refusal is not announced');
        check(!$('.modal #ok'), 'an Undo button is offered for a refused Undo');
        $('.modal #no').click();
        return waitFor('closed', function () { return !$('.modal'); }).then(function () { return openUndo('FXSELF68', tx.room); });
      }).then(function () {
        var s = $('.modal [data-refused] [data-why=room]');
        check(s && /FXSELF68 would lose its room, and a kiosk needs one/.test(s.textContent), 'the room is not named: ' + $('.modal').textContent.slice(0, 300));
        check(!$('.modal #ok'), 'an Undo button is offered for a refused Undo');
        $('.modal #no').click();
        return waitFor('closed', function () { return !$('.modal'); }).then(function () { return openUndo('FXSELF69', tx.del1); });
      }).then(function () {
        var s = $('.modal [data-refused] [data-why=deletedAgain]');
        check(s && /FXSELF69 was deleted again since/.test(s.textContent), 'the second delete is not named: ' + $('.modal').textContent.slice(0, 300));
        check(!$('.modal #ok'), 'an Undo button is offered for a restore of a device deleted again');
        $('.modal #no').click();
        return waitFor('closed', function () { return !$('.modal'); });
      }).then(function () { return 'a number held elsewhere, a room a kiosk needs and a delete done again are each named with what to fix first; no Undo button'; });
    }),
    step('Undo of an Add: the preview says Google Admin is not touched, the Undo takes the device out of the record only and says so', function () {
      var tx;
      return srv('addDevice', [{ serial: 'FXJ4NP1', school: 'NPS', role: 'spare', model: 'Chromebook' }]).then(function (r) {
        tx = r.txId;
        return openUndo('FXJ4NP1', tx);
      }).then(function () {
        var m = $('.modal');
        check(m.querySelector('[data-gadmin-kept]') && /Google Admin is not touched: the device keeps whatever Google Admin holds for it/.test(m.querySelector('[data-gadmin-kept]').textContent) && /not in the record/.test(m.textContent), 'the preview does not say what Google Admin keeps: ' + m.textContent.slice(0, 400));
        check(/Removed from the list again/.test(m.textContent) && !/Google Admin follows the record back/.test(m.textContent), 'the preview says: ' + m.textContent.slice(0, 300));
        check(m.querySelector('#ok') && !m.querySelector('[data-refused]'), 'no Undo button');
        m.querySelector('#ok').click();
        return waitFor('undone', function () { return !$('.modal') && /Google Admin was not touched: FXJ4NP1 keeps whatever it holds/.test(toasts()); }, 12000);
      }).then(function () {
        return srvv('searchList', '').then(function (r) {
          check(r.devices.every(function (d) { return d.serial !== 'FXJ4NP1'; }), 'the device is still in the record');
          return srvv('googleHolds', 'FXJ4NP1');
        });
      }).then(function (g) {
        check(g.found && g.status === 'ACTIVE', 'Google Admin no longer holds it active: ' + JSON.stringify(g));
        return 'removed from the record only; Google Admin still holds ' + g.status;
      });
    }),
    // Equipment holds no number (rule 39), so the question that a school change asks when the new school holds the device's number
    // (T68, rule 67) is seen on a lab station: Audit's "Move it to NPS in the record" for a Windows lab station whose name says NPS.
    // NPS's lab stations are given the range S1 to S1, so the number the move gives (S9) also passes the range and the question says how far (rule 65).
    step('Audit: moving a lab station back to NPS onto a number NPS holds asks first, says the new number and how far it passes the range, writes nothing on Cancel, and moves it after "Move it" (T68, rules 65 and 67)', function () {
      var rangeOf = function (r) {
        return srv('schoolsState', []).then(function (st) {
          var list = st.schools;
          list.find(function (x) { return x.code === 'NPS'; }).ranges = { 'lab station': r };
          return srv('saveSchools', [list]);
        });
      };
      return srv('setNumber', ['FXW1Y7C', 'S77']).then(function () {
        return srv('editDevice', ['FXW1Y7C', { school: 'NHS' }, {}]); // the record says NHS, its PDQ name says NPS
      }).then(function () { return srv('setNumber', ['FX58NZT', 'S77']); })
        .then(function () { return rangeOf({ from: '1', to: '1' }); })
        .then(function () {
          $('[data-tab=audit]').click();
          return waitFor('audit table', function () { return $('table[data-gt-id=audit]'); });
        }).then(function () {
          chooseSchool('All');
          type($('#auditq'), 'FXW1Y7C');
          return waitFor('the move finding', function () { return $$('[data-fix]').filter(function (b) { return b.textContent === 'Move it to NPS in the record'; })[0]; }, 20000);
        }).then(function (b) {
          b.click();
          return waitFor('the question', function () { return topModal() && topModal().querySelector('#yes') && /^Move FXW1Y7C to NPS\?/.test(topModal().querySelector('h2').textContent); }, 5000);
        }).then(function () {
          var t = topModal().textContent;
          check(/S77 is already used at NPS/.test(t) && /becomes S\d+ there/.test(t), 'the question: ' + t);
          check(/NPS lab stations run S1 to S1; S\d+ is \d+ beyond the end \(the range is unchanged\)/.test(t), 'the range line: ' + t);
          topModal().querySelector('#no').click();
          return waitFor('the question gone', function () { return !$('#yes'); });
        }).then(function () {
          return srv('devicePage', ['FXW1Y7C']).then(function (d) { check(d.record.school === 'NHS' && d.record.number === 'S77', 'Cancel wrote something: ' + d.record.school + ' ' + d.record.number); });
        }).then(function () {
          return waitFor('the finding after Cancel', function () { return $$('[data-fix]').filter(function (b) { return b.textContent === 'Move it to NPS in the record'; })[0]; }, 20000);
        }).then(function (again) {
          again.click();
          return waitFor('the question again', function () { return topModal() && topModal().querySelector('#yes'); }, 5000);
        }).then(function () {
          topModal().querySelector('#yes').click();
          return waitFor('moved', function () { return /beyond the end/.test(toasts()) && $$('.toast.warn').length > 0; }, 15000);
        }).then(function () {
          var said = toasts();
          return srv('devicePage', ['FXW1Y7C']).then(function (d) {
            check(d.record.school === 'NPS' && /^S\d+$/.test(d.record.number) && d.record.number !== 'S77', 'moved to ' + d.record.school + ' as ' + d.record.number);
            return rangeOf({ from: '', to: '' }).then(function () { return said.slice(0, 160); }); // put the range back to none
          });
        });
    }),
    // T80 (ADR-0005 rules 77 and 80): the steps below add and remove devices and import files, so they come last.
    step('Management: Import (devices) lists a Google Sheet and an Excel file with their kind, reads the Sheet from its first tab, and reviews its rows (T80, rule 77)', function () {
      return openManagement('import').then(function () {
        return waitFor('type cards', function () { return $('[data-imp-type=devices]'); });
      }).then(function (c) {
        c.click();
        return waitFor('both files', function () { return impFileBtn('F1 new devices (Google Sheet)') && impFileBtn('f1-new-devices.xlsx'); });
      }).then(function () {
        var kindOf = function (n) { return impFileBtn(n).closest('tr').children[1].textContent; };
        check(kindOf('F1 new devices (Google Sheet)') === 'Google Sheet' && kindOf('f1-new-devices.xlsx') === 'Excel file', 'the kinds are ' + kindOf('F1 new devices (Google Sheet)') + ' / ' + kindOf('f1-new-devices.xlsx'));
        check(/Excel \(\.xlsx\) files/.test($('main').textContent) && /Nothing is read until you press/.test($('main').textContent), 'the page does not say what the folder takes');
        impFileBtn('F1 new devices (Google Sheet)').click();
        return waitFor('review', function () { return $('[data-imp-run]') && /FXSHEET03/.test($('main').textContent) && /from F1 new devices \(Google Sheet\)/.test($('main').textContent) && $('[data-imp-run]'); });
      }).then(function (b) {
        check(!b.disabled && /Import 3 devices/.test(b.textContent), 'the import button says ' + b.textContent);
        check(/3 will be added/.test($('main').textContent), 'no count line: ' + $('main').textContent.slice(0, 200));
        $('[data-imp-back=file]').click();
        return waitFor('the file page', function () { return /Loaded from F1 new devices \(Google Sheet\) \(first tab, New devices\)/.test($('main').textContent); });
      }).then(function () {
        return srv('devicePage', ['FXSHEET01']).then(function (d) { if (!d || !d.notFound) throw new Error('FXSHEET01 is in the record: reading a Sheet must not import it'); return null; });
      }).then(function () {
        $('[data-imp-back=type]').click();
        return waitFor('types again', function () { return $('[data-imp-type=devices]'); });
      }).then(function () { return 'a Google Sheet is listed with its kind, read from its first tab and reviewed; nothing was imported by reading it'; });
    }),
    step('Management: Import (devices) from an Excel file: the review shows its rows, Import runs after 10 s, and the file moves to imported/ (T80, rule 77)', function () {
      return openManagement('import').then(function () {
        return waitFor('type cards', function () { return $('[data-imp-type=devices]'); });
      }).then(function (c) {
        c.click();
        return waitFor('the Excel file', function () { return impFileBtn('f1-new-devices.xlsx'); });
      }).then(function (f) {
        f.click();
        return waitFor('review', function () { return $('[data-imp-run]') && !$('[data-imp-run]').disabled && /FXXLSX001/.test($('main').textContent) && /from f1-new-devices\.xlsx/.test($('main').textContent) && $('[data-imp-run]'); });
      }).then(function (b) {
        check(/Import 3 devices/.test(b.textContent), 'the button says ' + b.textContent);
        b.click();
        return wait(10800).then(function () { return waitFor('the toast', function () { return /The file moved to tech-inventory-imports\/imported\/\d{4}-\d\d-\d\d devices \(sdomenicali\) f1-new-devices\.xlsx/.test(toasts()) && toasts(); }, 10000); });
      }).then(function () {
        return srv('devicePage', ['FXXLSX001']);
      }).then(function (d) {
        check(d.record.school === 'NHS' && d.record.room === 'Front lobby', 'FXXLSX001 is ' + d.record.school + ' / ' + d.record.room);
        return waitFor('types again', function () { return $('[data-imp-type=devices]'); });
      }).then(function (c) {
        c.click();
        return waitFor('the folder list without it', function () { return $$('[data-imp-file]').length === 1 && impFileBtn('F1 new devices (Google Sheet)'); }, 8000);
      }).then(function () { return 'imported from an Excel file, which moved to imported/'; });
    }),
    step('Remove for good: an admin removes a device deleted under a mistyped serial, from its own page and from the Deleted list in Search; the copy is made first, the Log says so, and the serial can be added again (T80, rule 80)', function () {
      var a = 'FXSELF80A', b = 'FXSELF80B';
      var addDeleted = function (serial) { return srv('addDevice', [{ serial: serial, school: 'NPS', role: 'spare' }]).then(function () { return srv('deleteDevice', [serial, 'other: typed it wrong']); }); };
      var ask = function (serial) {
        return waitFor('the question', function () { var m = topModal(); return m && new RegExp('Remove ' + serial + ' for good\\?').test(m.textContent) && /copied first/.test(m.textContent) && /cannot be undone/.test(m.textContent) && /added again/.test(m.textContent) && m.querySelector('#ok'); });
      };
      // The page's lists were read before these devices existed, so the first one is opened from the Log (read from the server).
      return addDeleted(a).then(function () { return addDeleted(b); }).then(function () {
        $('[data-tab=log]').click();
        return waitFor('the Log box', function () { return $('#logq'); });
      }).then(function (box) {
        type(box, b);
        return waitFor('the Delete line in the Log', function () { return $$('main tr.tx').filter(function (r) { return /Deleted FXSELF80B/.test(r.children[2].textContent); })[0]; }, 15000);
      }).then(function (row) {
        row.children[2].click();
        return waitFor('the serial link in its fields', function () { return $('main tr.det a.serial[data-device="' + b + '"]'); }, 10000);
      }).then(function (link) {
        link.click();
        return waitFor('the deleted device page', function () { return $('[data-a=undelete]') && $('[data-a=removeforgood]'); }, 15000);
      }).then(function () {
        check(/Remove for good/.test($('[data-a=removeforgood]').textContent), 'the button says ' + $('[data-a=removeforgood]').textContent);
        $('[data-a=removeforgood]').click();
        return ask(b);
      }).then(function () {
        topModal().querySelector('#no').click();
        return waitFor('closed', function () { return !$('.modal'); });
      }).then(function () {
        check($('[data-a=removeforgood]'), 'Cancel changed the page');
        $('[data-a=removeforgood]').click();
        return ask(b);
      }).then(function () {
        topModal().querySelector('#ok').click();
        return waitFor('removed', function () { return /FXSELF80B was removed for good\. It can be added again\./.test(toasts()) && /before Remove FXSELF80B for good/.test(toasts()) && !$('[data-a=undelete]'); }, 15000);
      }).then(function () {
        $('[data-tab=search]').click();
        if ($('[data-back]')) $('[data-back]').click();
        return waitFor('search box', function () { return $('#q'); });
      }).then(function () {
        type($('#q'), a);
        return waitFor('the Remove button in the Deleted group', function () { return $('#deletedGroup') && $('[data-rfg="' + a + '"]'); }, 20000);
      }).then(function (btn) {
        check(!$$('#fo tr[data-device="' + b + '"]').length, b + ' is still listed as deleted');
        btn.click();
        return ask(a);
      }).then(function () {
        topModal().querySelector('#ok').click();
        return waitFor('removed', function () { return /FXSELF80A was removed for good/.test(toasts()); }, 15000);
      }).then(function () {
        return waitFor('gone from the Deleted group', function () { return !$('[data-rfg="' + a + '"]') && !$$('#fo tr[data-device="' + a + '"]').length; }, 15000);
      }).then(function () {
        return srv('addDevice', [{ serial: a, school: 'NPS', role: 'spare' }]);
      }).then(function (r) {
        check(r.ok, 'the serial could not be added again: ' + r.message);
        return srv('logList', [200, 'remove for good']);
      }).then(function (l) {
        var rows = (l.rows || []).filter(function (x) { return x.action === 'Remove for good'; });
        check(rows.length === 2 && rows.every(function (x) { return x.tech === ADMIN && /^FXSELF80[AB]$/.test(x.serial); }), 'the Log lines: ' + JSON.stringify(rows.map(function (x) { return [x.tech, x.serial, x.action]; })));
        return 'removed from a deleted device page and from the Deleted list in Search, each after a copy of the record, with one Log line each; the serial was added again';
      });
    }),
    // T85 (ADR-0005 rules 94, 96): a student flag with its one-line note, and a person added by hand from the person picker.
    step('Student flags: a technician adds the OOD flag with a note from a student page; the chip shows on the page and in Search; the Search filter keeps only flagged students; the note is edited, the flag cleared, and Undo of the clear brings it back (T85, rule 94)', function () {
      var email, other, tx = {};
      var toSearch = function () {
        $('[data-tab=search]').click();
        if ($('[data-back]')) $('[data-back]').click();
        return waitFor('the search box', function () { return $('#q'); });
      };
      var openStudent = function (who) {
        return toSearch().then(function () {
          chooseSchool('NPS');
          if ($('[data-group=laptops]')) $('[data-group=laptops]').click();
          type($('#q'), who);
          return waitFor('the student chip', function () { return $('a[data-user="' + who + '"]'); }, 20000);
        }).then(function (a) { a.click(); return waitFor('the Flags card', function () { return $('#flagsCard') && $('#flagsCard h3') && $('[data-ua=assignmore]'); }, 15000); });
      };
      return srvv('searchList', 'NPS').then(function (l) {
        var plain = l.people.filter(function (x) { return x.role === 'student' && x.school === 'NPS' && !x.manual && !(x.flags || []).length; });
        check(plain.length > 1 && (l.flagList || []).indexOf('OOD') >= 0, 'not enough unflagged NPS students, or OOD is not in the flag list: ' + JSON.stringify(l.flagList));
        email = plain[0].email; other = plain[1].email;
        return openStudent(email);
      }).then(function () {
        check(!$$('.va-head .tag.flag').length && !$('[data-flagrow]'), 'the student already carries a flag');
        check($('#flagnew') && $$('#flagnew option').some(function (o) { return o.textContent === 'OOD'; }), 'OOD is not offered');
        check(/changes no Audit check/.test($('#flagsCard').textContent), 'the card does not say it changes no check');
        $('#flagnew').value = 'OOD';
        type($('#flagnewnote'), 'tuition paid by home district');
        $('[data-flag-add]').click();
        return waitFor('the flag row', function () { return $('[data-flagrow="OOD"]') && $$('.va-head .tag.flag').length === 1; }, 15000);
      }).then(function () {
        check($('[data-flag-note="OOD"]').value === 'tuition paid by home district', 'the note was not kept: ' + $('[data-flag-note="OOD"]').value);
        check($('.va-head .tag.flag').textContent === 'OOD', 'the chip says ' + $('.va-head .tag.flag').textContent);
        check($('#flagnew') === null, 'OOD is offered again though the student has it');
        return waitFor('the Log line', function () { return /Set flag/.test(($('.prof-log') || {}).textContent || ''); }, 15000);
      }).then(function () {
        // the chip in Search, and the filter: only flagged students match
        return toSearch().then(function () {
          type($('#q'), email);
          return waitFor('the chip with the flag', function () { var a = $('a[data-user="' + email + '"]'); return a && /OOD/.test(a.textContent) ? a : null; }, 20000);
        }).then(function () {
          check($('#flagpick') && $$('#flagpick option').some(function (o) { return o.value === 'OOD'; }), 'Search has no OOD filter');
          var f = $('#flagpick'); f.value = 'OOD'; f.dispatchEvent(new Event('change', { bubbles: true }));
          return waitFor('still listed under the filter', function () { return $('a[data-user="' + email + '"]'); });
        }).then(function () {
          type($('#q'), other);
          return waitFor('the unflagged student gone under the filter', function () { return !$('a[data-user="' + other + '"]'); });
        }).then(function () {
          var f = $('#flagpick'); f.value = ''; f.dispatchEvent(new Event('change', { bubbles: true }));
          return waitFor('listed again without the filter', function () { return $('a[data-user="' + other + '"]'); });
        });
      }).then(function () {
        // the Audit has the same filter; it keeps findings about flagged people only
        $('[data-tab=audit]').click();
        return waitFor('the Audit flag filter', function () { return $('#auditflag') && $('#auditq') && !$('main .shimmer'); }, 40000);
      }).then(function () {
        check($$('#auditflag option').some(function (o) { return o.value === 'OOD'; }), 'the Audit has no OOD filter');
        var f = $('#auditflag'); f.value = 'OOD'; f.dispatchEvent(new Event('change', { bubbles: true }));
        return waitFor('the Audit filtered', function () { return $('#auditflag') && $('#auditflag').value === 'OOD'; });
      }).then(function () {
        var f = $('#auditflag'); f.value = ''; f.dispatchEvent(new Event('change', { bubbles: true }));
        return waitFor('the Audit unfiltered', function () { return $('#auditflag') && $('#auditflag').value === ''; });
      }).then(function () {
        return openStudent(email);
      }).then(function () {
        type($('[data-flag-note="OOD"]'), 'tuition paid; transport by parent');
        $('[data-flag-save="OOD"]').click();
        return waitFor('the note saved', function () { return /note/i.test(toasts()) || /OOD flag/.test(toasts()); }, 10000);
      }).then(function () {
        return waitFor('the Log line for the note', function () { return /Flag note/.test(($('.prof-log') || {}).textContent || ''); }, 15000);
      }).then(function () {
        $('[data-flag-clear="OOD"]').click();
        return waitFor('the flag cleared', function () { return !$('[data-flagrow="OOD"]') && !$$('.va-head .tag.flag').length && $('#flagnew'); }, 15000);
      }).then(function () {
        return waitFor('the Clear flag line with its Undo', function () {
          var li = $$('.prof-log li, .prof-log tr').filter(function (x) { return /Clear flag/.test(x.textContent) && x.querySelector('[data-undo]'); })[0];
          return li ? li.querySelector('[data-undo]') : null;
        }, 15000);
      }).then(function (b) {
        b.click();
        return waitFor('the Undo preview', function () { var m = $('.modal'); return m && /^Undo Clear flag/.test(($('.modal h2') || {}).textContent || '') && m.querySelector('#ok'); });
      }).then(function () {
        check(/OOD/.test($('.modal').textContent), 'the Undo preview does not name the flag: ' + $('.modal').textContent);
        $('.modal #ok').click();
        return waitFor('the flag back', function () { return $('[data-flagrow="OOD"]') && $$('.va-head .tag.flag').length === 1; }, 15000);
      }).then(function () {
        check($('[data-flag-note="OOD"]').value === 'tuition paid; transport by parent', 'the note did not come back: ' + $('[data-flag-note="OOD"]').value);
        return srvv('clearFlag', email, 'OOD');
      }).then(function (r) {
        check(r.ok, 'clean-up failed');
        return 'OOD added with a note, shown as a chip on the page and in Search, filtered, note edited, cleared, and the clear undone';
      });
    }),
    step('Manual user: "Add a person by hand" in the person picker adds a student with no email, picks them for the device, shows a manual chip and the (manual) name; an admin cannot remove them while they hold a device, then removes them (T85, rule 96)', function () {
      var serial, mkey, name = 'Pat Selftest';
      return srvv('searchList', 'NPS').then(function (l) {
        var d = l.devices.filter(function (x) { return x.role === 'spare' && x.school === 'NPS'; })[0];
        check(d, 'no NPS spare to give out');
        serial = d.serial;
        $('[data-tab=search]').click();
        if ($('[data-back]')) $('[data-back]').click();
        return waitFor('the search box', function () { return $('#q'); });
      }).then(function () {
        chooseSchool('NPS');
        if ($('[data-group=laptops]')) $('[data-group=laptops]').click();
        type($('#q'), serial);
        key($('#q'), 'Enter');
        return waitFor('the device page', function () { return $('.serial-big') && $('.serial-big').textContent === serial && $('[data-a=assign]'); }, 20000);
      }).then(function () {
        $('[data-a=assign]').click();
        return waitFor('the picker', function () { return $('#pq') && $('#pa'); });
      }).then(function () {
        check(/No district email/.test($('#pmanual').textContent), 'the picker does not explain the box: ' + $('#pmanual').textContent);
        $('#pa').click();
        return waitFor('the box', function () { return $('#mu-name'); });
      }).then(function () {
        $('#mu-ok').click(); // no name yet
        check(/name/i.test(toasts()) && $('#mu-name'), 'an empty name was not refused: ' + toasts());
        type($('#mu-name'), name);
        type($('#mu-id'), '9000123');
        $('#mu-school').value = 'NPS';
        type($('#mu-note'), 'placed in district by the state');
        $('#mu-ok').click();
        return waitFor('the Keep question or the wait', function () { return $('#kp') || $('.btn.pending'); }, 15000).catch(function () { return null; });
      }).then(function () {
        keepOthersSoon();
        return waitFor('the new user', function () { return /Pat Selftest/.test(dd('Assigned user') || ''); }, 20000);
      }).then(function () {
        // the page names them with the word manual once the server's answer has redrawn it
        return waitFor('the name with the word manual', function () { return /\(manual\)/.test(dd('Assigned user') || ''); }, 20000);
      }).then(function () {
        return srvv('searchList', 'NPS');
      }).then(function (l) {
        var m = l.people.filter(function (x) { return x.manual && x.name === name; })[0];
        check(m && /^manual-\d{4}$/.test(m.email), 'the person is not in the user list as manual: ' + JSON.stringify(m));
        mkey = m.email;
        $('[data-tab=search]').click();
        if ($('[data-back]')) $('[data-back]').click();
        return waitFor('the search box', function () { return $('#q'); });
      }).then(function () {
        type($('#q'), 'selftest');
        return waitFor('the manual chip in Search', function () { var a = $('a[data-user="' + mkey + '"]'); return a && /manual/.test(a.textContent) ? a : null; }, 20000);
      }).then(function (a) {
        a.click();
        return waitFor('the manual page', function () { return $('#manualCard') && $('.va-head .tag.manual'); }, 15000);
      }).then(function () {
        check(!$$('.card h3').some(function (h) { return /Google admin user info/.test(h.textContent); }), 'a manual user has a Google card');
        check(/no district email/.test($('.va-head').textContent), 'the header does not say there is no email');
        check($('#flagnew'), 'a manual student cannot carry a flag');
        $('[data-manual-remove]').click();
        return waitFor('the question', function () { return $('.modal #yes'); });
      }).then(function () {
        $('.modal #yes').click();
        return waitFor('the refusal', function () { return /still holds a device/.test(toasts()); }, 10000);
      }).then(function () {
        return srvv('unassignDevice', serial, {});
      }).then(function (r) {
        check(r.ok, 'unassign failed: ' + JSON.stringify(r));
        $('[data-manual-remove]').click();
        return waitFor('the question again', function () { return $('.modal #yes'); });
      }).then(function () {
        $('.modal #yes').click();
        return waitFor('removed', function () { return /Removed\. Their name stays/.test(toasts()); }, 10000);
      }).then(function () {
        return srvv('searchList', 'NPS');
      }).then(function (l) {
        check(!l.people.some(function (x) { return x.email === mkey; }), 'the removed person is still in the user list');
        return mkey + ' added from the picker, given ' + serial + ', shown with a manual chip, removal refused while it held the device, then removed';
      });
    }),
    // --- Page fixes (second review): late replies, long jobs, double clicks, outages, contrast, keyboard ---------------------------
    step('Management: a reply that arrives while a form is typed in does not take the typing away; the bar says "Not saved yet" and Discard brings the saved value back (District)', function () {
      var saved, typed;
      callsClear();
      ['listTechs', 'archiveState', 'modelList', 'status'].forEach(function (n) { callRule({ name: n, delay: 2500 }); });
      return finishWith(openManagement('district').then(function () { return waitFor('the first District box', function () { return $('[data-district="0"]'); }); }).then(function (box) {
        saved = box.value; typed = saved + 'x';
        box.focus(); type(box, typed);
        check($('#mgstate').textContent === 'Not saved yet', 'the bar says: ' + $('#mgstate').textContent);
        return wait(3500);
      }).then(function () {
        var box = $('[data-district="0"]');
        check(box && box.value === typed, 'a late reply wiped the typed value: ' + (box && box.value));
        check(document.activeElement === box, 'the box lost focus when the late replies redrew the card');
        check($('#mgstate').textContent === 'Not saved yet', 'after the late replies the bar says: ' + $('#mgstate').textContent);
        $('[data-district-discard]').click();
        check($('[data-district="0"]').value === saved, 'Discard did not bring the saved value back: ' + $('[data-district="0"]').value);
        check($('#mgstate').textContent === 'All changes saved', 'after Discard the bar says: ' + $('#mgstate').textContent);
        return '"' + typed + '" survived four late replies; Discard restored "' + saved + '"';
      }), callsClear);
    }),
    step('Management: a ticked Audit flag stays ticked and greyed through late replies; Discard puts it back (rule: nothing typed is lost to a redraw)', function () {
      var was;
      callsClear();
      ['listTechs', 'archiveState', 'modelList', 'status'].forEach(function (n) { callRule({ name: n, delay: 2500 }); });
      return finishWith(openManagement('flags').then(function () { return waitFor('the flags', function () { return $('[data-flag-on="0"]'); }); }).then(function (cb) {
        was = cb.checked;
        cb.click();
        check(cb.checked === !was, 'the click did not change the tick');
        check($('#mgstate').textContent === 'Not saved yet', 'the bar says: ' + $('#mgstate').textContent);
        return wait(3500);
      }).then(function () {
        var cb = $('[data-flag-on="0"]');
        check(cb.checked === !was, 'a late reply put the tick back');
        check(cb.closest('tr').classList.contains('flag-off') === !cb.checked, 'the row is greyed the other way round from its tick');
        check($('#mgstate').textContent === 'Not saved yet', 'after the late replies the bar says: ' + $('#mgstate').textContent);
        $('[data-flags-discard]').click();
        check($('[data-flag-on="0"]').checked === was, 'Discard did not put the tick back');
        check($('#mgstate').textContent === 'All changes saved', 'after Discard the bar says: ' + $('#mgstate').textContent);
      }), callsClear);
    }),
    step('Audit: the older of two reloads, arriving last, does not bring a hidden finding back', function () {
      var a, b;
      callsClear();
      $('[data-tab=audit]').click();
      var open = function () { return $$('table[data-gt-id=audit] tr[data-af]').filter(function (r) { return $('[data-hide]:not([data-unhide])', r); }); };
      return finishWith(waitFor('the Audit', function () { return $('#auditq') && !$('main .shimmer') && $('table[data-gt-id=audit]'); }, 12000).then(function () {
        if ($('#auditq').value) type($('#auditq'), ''); // an earlier step left its search in the box
        var flag = $('#auditflag');
        if (flag && flag.value) { flag.value = ''; flag.dispatchEvent(new Event('change', { bubbles: true })); }
        return waitFor('two findings to hide', function () { return open().length >= 2; }, 6000);
      }).catch(function (e) {
        throw new Error(e.message + ' (rows ' + $$('table[data-gt-id=audit] tr[data-af]').length + ', search "' + ($('#auditq') || {}).value + '", school ' + ($('#school') || {}).value + ', filters ' + $$('.gf.on').length + ', main: ' + $('main').textContent.slice(0, 160) + ')');
      }).then(function () {
        var rows = open();
        a = rows[0].getAttribute('data-af'); b = rows[1].getAttribute('data-af');
        callRule({ name: 'auditList', nth: 1, delay: 3000 }); // the reload after Hide A is slow
        $('[data-hide]:not([data-unhide])', rows[0]).click();
        return wait(300);
      }).then(function () {
        $('table[data-gt-id=audit] tr[data-af="' + CSS.escape(b) + '"] [data-hide]:not([data-unhide])').click(); // its reload is fast
        return wait(1500);
      }).then(function () {
        check(!$('table[data-gt-id=audit] tr[data-af="' + CSS.escape(b) + '"]:not(.hid)') || !!$('details.hid tr[data-af="' + CSS.escape(b) + '"]'), 'B is still on the open list 1.5 s after it was hidden');
        return wait(3000);
      }).then(function () {
        var onList = $$('table[data-gt-id=audit] tr[data-af="' + CSS.escape(b) + '"]').filter(function (r) { return !r.closest('details.hid'); }).length;
        check(onList === 0, 'B came back on the open list after the older reload arrived last');
        return srvv('auditList', '');
      }).then(function (list) { // put both back
        var ids = [a, b];
        return list.findings.filter(function (f) { return ids.indexOf(f.id) >= 0 && f.hidden; }).reduce(function (p, f) {
          return p.then(function () { return srvv('unhideFinding', f.hidden.rule, []); });
        }, Promise.resolve());
      }).then(function () { return 'B stayed hidden when the older reload landed last'; }), callsClear);
    }),
    step('A long job the page stops waiting for says it may still finish and keeps its button off, even through a redraw; a second click sends nothing, and the button comes back after a while (Archive now)', function () {
      var undo = fastTimers({ 390000: 4000, 120000: 3000 }), button, sent;
      callsClear();
      callRule({ name: 'archiveNow', drop: true });
      return finishWith(openManagement('archive').then(function () { return waitFor('Archive now', function () { return $('[data-ar-now]'); }); }).then(function (b) {
        button = b; sent = callCount('archiveNow');
        b.click();
        check(b.disabled && b.getAttribute('aria-busy') === 'true', 'the button is not off while the job runs');
        return wait(4600);
      }).then(function () {
        check(/taking longer than usual/.test(toasts()) && /check the Log/.test(toasts()), 'no word that it may still finish: ' + toasts());
        check(!/Try again/.test(toasts()), 'the toast invites a second try: ' + toasts());
        check($('.toast.warn') && !$('.toast.err'), 'a timeout shows as a warning, not a red error');
        check(button.disabled, 'the button came back while the server may still be working');
        button.click();
        $('[data-mgmt=archive]').click(); // a redraw makes a new button
        var again = $('[data-ar-now]');
        check(again && again.disabled, 'the redrawn button is on');
        again.click();
        check(callCount('archiveNow') === sent + 1, 'the page sent ' + (callCount('archiveNow') - sent) + ' copies');
        return wait(3500);
      }).then(function () {
        check($('[data-ar-now]') && !$('[data-ar-now]').disabled, 'the button never came back');
        return 'one call; warned after the page stopped waiting; off through a redraw; back after the wait';
      }), function () { undo(); callsClear(); });
    }),
    step('Audit: a double click on a fix that asks first opens one dialog; answering starts one countdown; Click to undo gives the fix its own label back and writes nothing', function () {
      var btn, label, id, writes;
      callsClear();
      $('[data-tab=audit]').click();
      return finishWith(waitFor('the Audit', function () { return $('#auditq') && $('table[data-gt-id=audit]') && !$('main .shimmer'); }, 12000).then(function () {
        type($('#auditq'), 'no assigned device');
        return waitFor('a Give fix', function () { return $$('tr[data-af^="nodevice:"] button[data-fix]').filter(function (x) { return /^Give /.test(x.textContent); })[0]; });
      }).then(function (b) {
        btn = b; label = b.textContent; id = b.closest('tr').getAttribute('data-af'); writes = callCount('assignDevice');
        callRule({ name: 'askFirst', delay: 1500 });
        b.click();
        return wait(250);
      }).then(function () {
        btn.click(); // the second click of a double click, while the first round trip is out
        return wait(2200);
      }).then(function () {
        check(callCount('askFirst') === 1, 'the double click asked ' + callCount('askFirst') + ' times');
        check($$('.modal').length === 1, $$('.modal').length + ' dialogs are open');
        $('.modal #yes').click();
        // The spare may hold a room from an earlier step: a room question follows (an assigned device has no room, owner decision 2026-12-28).
        return waitFor('the countdown', function () {
          var m = $('.modal');
          if (m && /room will be cleared/i.test(m.textContent) && m.querySelector('#yes')) { m.querySelector('#yes').click(); return null; }
          return $('.btn.pending[data-fix]');
        }, 8000).catch(function (e) {
          throw new Error(e.message + ' [dialogs open: ' + $$('.modal').map(function (m) { return m.textContent.slice(0, 200); }).join(' / ') + ']');
        });
      }).then(function (p) {
        check(/Click to undo/.test(p.textContent), 'the countdown says: ' + p.textContent);
        p.click();
        return wait(500);
      }).then(function () {
        var row = $('tr[data-af="' + CSS.escape(id) + '"]');
        var b = row && $$('button[data-fix]', row).filter(function (x) { return !x.classList.contains('pending'); })[0];
        check(b && b.textContent === label, 'after Click to undo the fix reads "' + (b && b.textContent) + '", not "' + label + '"');
        check(!$('.btn.pending'), 'a false "Click to undo" is left on the page');
        check(row && $$('button[data-fix]', row).every(function (x) { return !x.disabled; }), 'a fix button in the row stayed off');
        check(/Cancelled .*nothing was written/.test(toasts()), 'no word that nothing was written: ' + toasts());
        return wait(8000).then(function () { check(callCount('assignDevice') === writes, 'something was written after Click to undo'); });
      }).then(function () { type($('#auditq'), ''); return 'one dialog, one countdown, cancelled, nothing written'; }), callsClear);
    }),
    step('A reply that redraws the page does not take the focus or the caret out of the Audit or Log search box', function () {
      var school, other;
      callsClear();
      $('[data-tab=audit]').click();
      return finishWith(waitFor('the Audit', function () { return $('#auditq') && $('table[data-gt-id=audit]') && !$('main .shimmer'); }, 12000).then(function () {
        school = $('#school').value;
        other = $$('#school option').map(function (o) { return o.value; }).filter(function (v) { return v !== school; })[0];
        check(other, 'no other school to pick');
        callRule({ name: 'searchList', nth: 1, delay: 3000 });
        var sel = $('#school'); sel.value = other; sel.dispatchEvent(new Event('change', { bubbles: true }));
        return wait(300);
      }).then(function () {
        var box = $('#auditq'); box.focus(); type(box, 'pi'); box.setSelectionRange(2, 2);
        return wait(3500);
      }).then(function () {
        var box = $('#auditq');
        check(document.activeElement === box, 'the Audit search box lost focus when the device list arrived (active: ' + document.activeElement.tagName + ')');
        check(box.selectionStart === 2 && box.value === 'pi', 'caret ' + box.selectionStart + ', value "' + box.value + '"');
        type(box, '');
        $('[data-tab=log]').click();
        return waitFor('the Log box', function () { return $('#logq') && $('#logcount'); });
      }).then(function () {
        callRule({ name: 'searchList', nth: 1, delay: 3000 });
        var sel = $('#school'); sel.value = school; sel.dispatchEvent(new Event('change', { bubbles: true }));
        return wait(300);
      }).then(function () {
        var q = $('#logq'); q.focus(); type(q, 'Stel'); q.setSelectionRange(4, 4);
        return wait(3500);
      }).then(function () {
        var q = $('#logq');
        check(document.activeElement === q, 'the Log search box lost focus when the device list arrived');
        check(q.selectionStart === 4 && q.value === 'Stel', 'caret ' + q.selectionStart + ', value "' + q.value + '"');
        type(q, '');
        return 'focus and caret kept in both boxes';
      }), callsClear);
    }),
    step('Log: a row opens from the keyboard (it can be focused; Enter and Space open and close it) and says whether it is open', function () {
      $('[data-tab=log]').click();
      return waitFor('log rows', function () { return $('tr[data-tx]'); }).then(function (row) {
        var id = row.getAttribute('data-tx'), again = function () { return $('tr[data-tx="' + CSS.escape(id) + '"]'); };
        check(row.getAttribute('tabindex') === '0' && row.getAttribute('aria-expanded') === 'false', 'a row cannot be reached from the keyboard, or does not say it is closed');
        row.focus(); key(row, 'Enter');
        check(again().getAttribute('aria-expanded') === 'true' && $('main tr.det'), 'Enter did not open the row');
        check(document.activeElement === again(), 'focus left the row when it opened');
        key(again(), ' ');
        check(again().getAttribute('aria-expanded') === 'false' && !$('main tr.det'), 'Space did not close the row');
        return 'Enter opens, Space closes, focus stays on the row';
      });
    }),
    step('Offline: opening Management says once, in plain words, that the server cannot be reached; an expired sign-in says to reload and sign in again; no raw error text', function () {
      var names = ['auditList', 'schoolsState', 'status', 'waitingWrites', 'listTechs', 'archiveState', 'modelList', 'districtState', 'importFiles'];
      var gone = function () { $$('.toast').forEach(function (t) { t.remove(); }); };
      callsClear(); gone();
      names.forEach(function (n) { callRule({ name: n, fail: 'NetworkError: Connection failure due to HTTP 0' }); });
      $('[data-tab=management]').click();
      return finishWith(wait(1500).then(function () {
        var t = $$('.toast');
        check(t.length === 1, t.length + ' messages for one outage: ' + toasts());
        check(/Can.t reach the server\. Check the network, then reload\./.test(t[0].textContent), 'the message says: ' + t[0].textContent);
        check(!/NetworkError|HTTP 0|AI-safe report/.test(toasts()), 'raw text or a report button: ' + toasts());
        gone(); callsClear();
        callRule({ name: 'status', fail: 'ScriptError: Authorization is required to perform that action.' });
        $('[data-mgmt=status]').click();
        $('[data-tab=search]').click();
        $('[data-tab=management]').click();
        return wait(1500);
      }).then(function () {
        var t = $$('.toast');
        check(t.length === 1 && /sign-in expired/.test(t[0].textContent) && /sign in again/.test(t[0].textContent), 'the message says: ' + toasts());
        check(!/Authorization is required/.test(toasts()), 'raw Apps Script text shows');
        check($('[data-reload]'), 'no Reload button');
        return 'one notice each; the sign-in one has a Reload button';
      }), function () { gone(); callsClear(); });
    }),
    step('A page from an older build says once, calmly, that a new version is out, with a Reload that asks before it drops what was typed', function () {
      var real = BOOT.build, realConfirm = window.confirm, asked = [], gone = function () { $$('.toast').forEach(function (t) { t.remove(); }); };
      check(/^[0-9a-f]{16}$/.test(real || ''), 'the page has no build id: ' + real);
      window.__gtiStay = 'still here';
      gone();
      BOOT.build = 'an-older-build'; // as if a new version had been deployed since this page opened
      var done = function () { BOOT.build = real; window.confirm = realConfirm; $$('[data-typed-probe]').forEach(function (n) { n.remove(); }); gone(); };
      return finishWith(wait(21000).then(function () { // the page asks at most every 20 seconds
        document.dispatchEvent(new Event('visibilitychange')); // the tab is shown again
        return waitFor('the notice', function () { return $('[data-notice=build]'); }, 8000);
      }).then(function (n) {
        check(n.textContent.replace(/\s+/g, ' ').trim() === 'A new version is out. Reload the page. Reload', 'it says: ' + n.textContent);
        check($('[data-notice=build] [data-reload]'), 'no Reload button');
        check(n.className.indexOf('err') < 0, 'a calm notice is not an error: ' + n.className);
        document.dispatchEvent(new Event('visibilitychange'));
        return wait(300);
      }).then(function () {
        check($$('[data-notice=build]').length === 1, 'the notice shows more than once');
        // Half a change typed in a window: Reload asks, and "no" leaves the page as it was.
        var probe = document.createElement('div');
        probe.className = 'modal'; probe.setAttribute('data-typed-probe', '1'); probe.style.display = 'none';
        probe.innerHTML = '<textarea>half a note</textarea>';
        document.body.appendChild(probe);
        window.confirm = function (m) { asked.push(m); return false; };
        $('[data-notice=build] [data-reload]').click();
        return wait(300);
      }).then(function () {
        check(asked.length === 1 && /Reloading drops what you typed/.test(asked[0]), 'Reload did not ask first: ' + JSON.stringify(asked));
        check(window.__gtiStay === 'still here' && $('[data-notice=build]'), 'the page reloaded or lost its notice after "no"');
        return 'notice shown once; Reload asked "' + asked[0] + '"';
      }), done);
    }),
    step('The chosen button in a Management card is readable: contrast above 4.5:1 (Bulk selection, Rollover choice, Calendar year)', function () {
      function lum(c) { var m = /rgba?\((\d+), (\d+), (\d+)/.exec(c), v = [1, 2, 3].map(function (i) { var x = Number(m[i]) / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }
      function ratio(el) { var s = getComputedStyle(el), a = lum(s.color), b = lum(s.backgroundColor); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }
      var probe = document.createElement('div'); probe.className = 'mg';
      probe.innerHTML = '<button class="btn on">Chosen</button><section class="sstep"><div class="sbtns"><button class="btn on">Done</button></div></section>';
      document.body.appendChild(probe);
      var r = $$('.btn.on', probe).map(ratio);
      probe.remove();
      check(r.every(function (x) { return x >= 4.5; }), 'contrast ' + r.map(function (x) { return x.toFixed(2); }).join(', ') + ':1');
      return r.map(function (x) { return x.toFixed(1) + ':1'; }).join(', ');
    }),
    // Decision D6: a swap of students at two schools gives each device its own question, so the answer is one Move or Keep per device (opts.schoolMoves).
    step('Swap of two students at other schools asks Move or Keep for each device on its own, and writes each device as it was answered (decision D6)', function () {
      var a = 'FXSWP001', b = 'FXSWP002', kept = ($('#school') || {}).value, X, Z;
      return srvv('searchList', '').then(function (L) {
        var held = {};
        L.devices.forEach(function (d) { if (d.person) held[d.person] = true; });
        var kid = function (school) {
          var all = L.people.filter(function (p) { return p.role === 'student' && p.school === school && !p.suspended && !p.manual; });
          return all.filter(function (p) { return !held[p.email]; })[0] || all[0];
        };
        X = kid('NES'); Z = kid('NHS');
        check(X && Z && X.email !== Z.email, 'the sample has no student at NES and at NHS');
        return srvv('addDevice', { serial: a, school: 'NPS', role: 'spare', model: 'Dell 3120' });
      }).then(function (r) {
        check(r && r.ok, a + ' was not added: ' + (r && r.message));
        return srvv('addDevice', { serial: b, school: 'NPS', role: 'spare', model: 'Dell 3120' });
      }).then(function (r) {
        check(r && r.ok, b + ' was not added: ' + (r && r.message));
        return srvv('assignDevice', a, X.email, { schoolMove: 'keep' });
      }).then(function (r) {
        check(r && r.ok, a + ' was not given: ' + (r && r.message));
        return srvv('assignDevice', b, Z.email, { schoolMove: 'keep' });
      }).then(function (r) {
        check(r && r.ok, b + ' was not given: ' + (r && r.message));
        return srvv('swapDevices', a, b, {});
      }).then(function (ask) {
        check(ask && ask.ok === false && ask.school && ask.school.also && ask.school.also.length === 1, 'the server does not ask about both devices at once: ' + JSON.stringify(ask));
        $('[data-tab=search]').click();
        return waitFor('the search page', function () { return $('#q') && $('#school'); });
      }).then(function () {
        chooseSchool('NPS');
        return reloadList();
      }).then(function () {
        return openDevicePage(a, '[data-a=swap]');
      }).then(function () {
        $('[data-a=swap]').click();
        return waitFor('picker', function () { return $('#pq'); });
      }).then(function (box) {
        type(box, b);
        key(box, 'Enter');
        return waitFor('the school question for both devices', function () { var m = $('.modal'); return m && m.querySelector('.school-ask') && m.querySelector('#go'); }, 8000);
      }).then(function () {
        var m = $('.modal'), sets = $$('.school-ask', m);
        check(sets.length === 2 && /Move 2 devices\?/.test(m.querySelector('h2').textContent), 'one question for each device, got ' + sets.length + ': ' + m.textContent.slice(0, 200));
        check(!m.querySelector('#mv') && !m.querySelector('#kp'), 'a single Move or Keep button answers for both');
        [a, b].forEach(function (s) {
          var set = m.querySelector('[data-school-serial=' + s + ']');
          check(set && set.querySelectorAll('input[type=radio]').length === 2 && /is at NPS/.test(set.textContent), s + ' has no Move/Keep pair of its own: ' + (set && set.textContent));
          check(set.querySelector('input[value=move]').checked, s + ' does not start on Move');
        });
        m.querySelector('[data-school-serial=' + a + '] input[value=keep]').click();
        m.querySelector('#go').click();
        return untilDevice(b, function (d) { return d.record.person === X.email; });
      }).then(function () { return untilDevice(a, function (d) { return d.record.person === Z.email; }); }).then(function (da) {
        check(da.record.school === 'NPS', a + ' was answered Keep but is at ' + da.record.school);
        return srvv('devicePage', b).then(function (db) {
          check(db.record.school === 'NES', b + ' was answered Move but is at ' + db.record.school);
          return srvv('unassignDevice', a, {});
        });
      }).then(function () {
        return srvv('unassignDevice', b, {});
      }).then(function () {
        return srvv('deleteDevice', a, 'other: self-test');
      }).then(function () {
        return srvv('deleteDevice', b, 'other: self-test');
      }).then(function () {
        if (kept) chooseSchool(kept);
        return a + ' kept at NPS, ' + b + ' moved to NES';
      });
    }),
    // Decision D17: an Undo gives a device back to a person whose Google account is suspended now; it goes ahead, and the preview says so.
    step('Undo preview says plainly that the person a device goes back to is suspended, still offers the Undo, and the Undo puts the device back with them (decision D17)', function () {
      var s = 'FXUSP001', susp, tx;
      return srvv('searchList', '').then(function (L) {
        susp = L.people.filter(function (p) { return p.suspended && p.role === 'student' && !p.manual; })[0];
        check(susp, 'the sample has no suspended student');
        return srvv('addDevice', { serial: s, school: 'NPS', role: 'spare', model: 'Dell 3120' });
      }).then(function (r) {
        check(r && r.ok, s + ' was not added: ' + (r && r.message));
        return srvv('assignDevice', s, susp.email, { suspendedOk: true, schoolMove: 'keep' });
      }).then(function (r) {
        check(r && r.ok, s + ' was not given to the suspended account: ' + (r && r.message));
        return srvv('unassignDevice', s, {});
      }).then(function (r) {
        check(r && r.ok && r.txId, 'unassign: ' + JSON.stringify(r));
        tx = r.txId;
        return openUndo(s, tx);
      }).then(function () {
        var m = $('.modal'), line = m.querySelector('[data-suspended=' + s + ']');
        check(line && line.textContent.indexOf(susp.name) === 0 && /^.+ is suspended: the device goes back to them anyway\.$/.test(line.textContent), 'the suspended line says: ' + (line && line.textContent) + ' / ' + m.textContent.slice(0, 300));
        check(m.querySelector('#ok') && !m.querySelector('[data-refused]') && !m.querySelector('[data-blocked]'), 'the Undo is not on offer');
        m.querySelector('#ok').click();
        return untilDevice(s, function (d) { return d.record.person === susp.email; });
      }).then(function (d) {
        check(d.record.role === 'assigned', s + ' went back to the suspended person as ' + d.record.role);
        return srvv('unassignDevice', s, {});
      }).then(function () { return srvv('deleteDevice', s, 'other: self-test'); }).then(function () { return 'the Undo went ahead for a suspended account'; });
    }),
    // Rule 92: the calendar step's Undo comes back as `records`, the same plain lines a flag change's Undo shows.
    step('Undo of a skipped school calendar step lists what goes back in plain words, offers the Undo, and the step is not chosen again after it (rules 89, 92)', function () {
      var tx;
      return srvv('calendarStep', 'skip').then(function (r) {
        check(r && r.ok, 'skip: ' + JSON.stringify(r));
        return srvv('logList', 5, 'School calendar step');
      }).then(function (L) {
        check(L.rows.length && L.rows[0].field === 'summer step', 'the Log has no row for the skip: ' + JSON.stringify(L.rows.slice(0, 1)));
        tx = L.rows[0].txId;
        return openUndo('School calendar step', tx);
      }).then(function () {
        var m = $('.modal');
        check(/School calendar for next year \(\d{4}-\d{2}\): not chosen again/.test(m.textContent), 'the line that goes back is not shown: ' + m.textContent.slice(0, 300));
        check(m.querySelector('#ok') && !m.querySelector('[data-refused]') && !/Nothing in the master record to undo/.test(m.textContent), 'no Undo button, or it says there is nothing to undo: ' + m.textContent.slice(0, 300));
        $$('.toast').forEach(function (t) { t.remove(); });
        m.querySelector('#ok').click();
        return waitFor('undone', function () { return !$('.modal') && /Undone/.test(toasts()); }, 12000);
      }).then(function () { return srvv('auditList', ''); }).then(function (a) {
        check(!a.findings.some(function (f) { return f.check === 'calendarSkipped'; }), 'the step is still skipped after its Undo');
        return 'the skip is gone again';
      });
    }),
    // Rule 6: no device lacks a school, so only an edit of the Sheet by hand leaves one. Such a device takes no change but its Fill in:
    // the refusal names it, and the page opens the Fill in box with the server's words (needFill) instead of asking a question.
    step('A change refused because the device has no school opens the Fill in box with the server\'s words before the wait, and Save gives it the school (rule 6)', function () {
      var serial = 'FXSCH0001';
      return srvv('addDevice', { serial: serial, school: 'NPS', role: 'spare', model: 'Dell 3120' }).then(function (r) {
        check(r && r.ok, serial + ' was not added: ' + (r && r.message));
        return fake('deviceByHand', { tab: 'Devices', serial: serial, patch: { school: '' } });
      }).then(function () {
        return openDevicePage(serial, '[data-a=delete]');
      }).then(function () {
        $$('.toast').forEach(function (t) { t.remove(); });
        $('[data-a=delete]').click();
        return waitFor('delete box', function () { return $('.modal #why'); });
      }).then(function (box) {
        box.value = 'self-test';
        $('.modal #ok').click();
        return waitFor('the Fill in box', function () { return $('.modal #fv-school'); }, 8000);
      }).then(function (sel) {
        var m = $('.modal');
        check(/Pick its school first: FXSCH0001 has no school/.test(m.textContent), 'the box does not carry the server\'s words: ' + m.textContent.slice(0, 250));
        check(!$('.btn.pending'), 'the wait started although the device has no school');
        check(!m.querySelector('#fv-role'), 'the box asks for more than the school');
        return srvv('devicePage', serial).then(function (d) {
          check(d.inInventory, 'the refused Delete took the device out of inventory');
          sel.value = 'NES';
          m.querySelector('#ok').click();
          return untilDevice(serial, function (x) { return x.record.school === 'NES'; });
        });
      }).then(function (d) {
        check(d.inInventory && d.record.role === 'spare', 'Fill in changed more than the school: ' + JSON.stringify(d.record));
        return srvv('deleteDevice', serial, 'other: self-test');
      }).then(function () { return serial + ' filled in at NES'; });
    }),
    // A deleted device always has a school too, so Undelete asks nothing; a Deleted_Devices row damaged by hand is refused with the tab and column to correct.
    step('Undelete asks no school question: a row whose School cell was blanked by hand is refused naming the tab and column, and comes back once the cell is corrected (rule 6)', function () {
      var serial = 'FXSCH0002';
      return srvv('addDevice', { serial: serial, school: 'NPS', role: 'spare', model: 'Dell 3120' }).then(function (r) {
        check(r && r.ok, serial + ' was not added: ' + (r && r.message));
        return srvv('deleteDevice', serial, 'other: self-test');
      }).then(function (r) {
        check(r && r.ok, serial + ' was not deleted: ' + (r && r.message));
        return fake('deviceByHand', { tab: 'Deleted_Devices', serial: serial, patch: { school: '' } });
      }).then(function () {
        return openDevicePage(serial, '[data-a=undelete]');
      }).then(function () {
        $$('.toast').forEach(function (t) { t.remove(); });
        $('[data-a=undelete]').click();
        return waitFor('the refusal', function () { return /cannot come back: the School cell of its row in the Deleted_Devices tab is blank/.test(toasts()); }, 20000);
      }).then(function () {
        check(!$('.modal'), 'the page asked a question instead of saying what to correct: ' + (($('.modal') || {}).textContent || '').slice(0, 200));
        return srvv('devicePage', serial);
      }).then(function (d) {
        check(!d.inInventory, 'the refused Undelete brought the device back');
        return fake('deviceByHand', { tab: 'Deleted_Devices', serial: serial, patch: { school: 'NHS' } });
      }).then(function () { return srvv('undeleteDevice', serial, {}); }).then(function (r) {
        check(r && r.ok, 'Undelete after the correction: ' + JSON.stringify(r));
        return srvv('devicePage', serial);
      }).then(function (d) {
        check(d.inInventory && d.record.school === 'NHS' && d.record.role === 'spare', 'it came back as ' + d.record.school + ' ' + d.record.role);
        return srvv('deleteDevice', serial, 'other: self-test');
      }).then(function () { return serial + ' refused, then back at NHS'; });
    }),
    // Rule 42: assigned Windows desktops are a role of their own in the usage grid, off to begin with.
    step('Management: Schools usage grid lists "Assigned Windows desktops" for Unused, off to begin with, with a Default once it is switched on (rule 42)', function () {
      return openManagement('schools').then(function () {
        return waitFor('the school buttons', function () { return $('[data-school-pick=NPS]'); });
      }).then(function (b) {
        b.click();
        return waitFor('the usage grid', function () { return $('[data-school-usage="unused:windows desktop"]'); });
      }).then(function (box) {
        var row = box.closest('tr'), label = box.getAttribute('aria-label');
        check(/^Assigned Windows desktops/.test(row.firstChild.textContent) && /Assigned Windows desktops at NPS/.test(label), 'the row says: ' + row.firstChild.textContent + ' / ' + label);
        check(!box.checked && !$('[data-school-usage-dflt="unused:windows desktop"]'), 'desktops do not start off');
        check(!/windows desktop/.test($('main').textContent), 'the role key shows in the page: ' + (/.{20}windows desktop.{10}/.exec($('main').textContent) || [''])[0]);
        check(/assigned Windows desktops, kiosks, equipment, loaners\) starts off until an admin switches it on/.test($('main').textContent), 'the help does not say desktops start off');
        box.checked = true;
        box.dispatchEvent(new Event('change', { bubbles: true }));
        check($('[data-school-usage-dflt="unused:windows desktop"]'), 'no Default button beside the switched-on desktops');
        $('[data-school-usage-dflt="unused:windows desktop"]').click();
        check(!$('[data-school-usage="unused:windows desktop"]').checked && !$('[data-school-usage-dflt="unused:windows desktop"]'), 'Default did not put it back');
        return 'off to begin with, Default puts it back';
      });
    }),
    // Owner decision 2026-12-28: a change still counting down when the tab closes or reloads asks first (the browser's own "Leave site?").
    step('Closing or reloading the tab while a change counts down asks first, the countdown carries on when the person stays, and with nothing counting down nothing is asked', function () {
      var serial;
      var leave = function () { var e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
      return srvv('searchList', 'NPS').then(function (L) {
        serial = L.devices.filter(function (d) { return d.role === 'spare'; })[0].serial;
        return openDevicePage(serial, '[data-a=seen]');
      }).then(function () {
        check(!leave(), 'the tab asked with nothing counting down');
        $$('.toast').forEach(function (t) { t.parentNode.removeChild(t); });
        $('[data-a=seen]').click();
        return waitFor('the countdown', function () { return $('[data-a=seen].pending'); }, 8000);
      }).then(function () {
        check(leave(), 'the tab did not ask while a change counted down');
        check($('[data-a=seen].pending'), 'the question stopped the countdown');
        return waitFor('the change written', function () { return !$('[data-a=seen].pending') && /1 marked seen/.test(toasts()); }, 20000);
      }).then(function () {
        check(!leave(), 'the tab still asks after the change was written');
        return 'asked while it counted down, written when the person stayed';
      });
    }),
    step('About: says IIQ\u2019s owner field goes stale from go-live and the tool leaves it alone, and never says nobody types people in', function () {
      $('[data-tab=about]').click();
      return waitFor('about', function () { return $('#about'); }).then(function (a) {
        var t = a.textContent;
        check(/IIQ[\u2019']s owner field goes stale from go-live; the tool leaves it alone\./.test(t), 'the sentence is missing');
        check(!/[Nn]obody types people|comes only from the nightly/.test(t), 'a statement that nobody types people in is still on the page');
        return 'sentence there';
      });
    }),
    // Room lists per school (owner, 2026-12-28): an admin keeps the list in Management → Rooms, technicians pick from it. These steps stay last: once
    // NES has a list, a room typed for an NES device must be on it. NES is used because no earlier step edits a room there.
    step('Management: Rooms keeps a list for each school: add one, paste many (a repeat is said, not added), rename, take one off; each Save shows what it will do; the Log has a "Rooms at NES" entry and its Undo puts the room back', function () {
      var untilRooms = function (test) {
        var tries = 0;
        return (function poll() {
          return srvv('roomsState', 'NES').then(function (st) {
            if (test(st)) return st;
            if (++tries > 40) throw new Error('timed out waiting for the list: ' + JSON.stringify(st.rooms));
            return wait(250).then(poll);
          });
        })();
      };
      var saveIt = function (said) {
        $('[data-rooms-save]').click();
        return waitFor('the preview', function () { var m = $('.modal'); return m && m.querySelector('#roomslines') && m.querySelector('#ok') && !m.querySelector('#ok').disabled ? m.querySelector('#ok') : null; }, 10000).then(function (ok) {
          var t = $('.modal').textContent;
          check(said.test(t), 'the preview does not say what it will do (' + said + '): ' + t);
          ok.click();
          return waitFor('the save to finish', function () { return !$('.modal') && !$('#roomsproblems'); }, 10000);
        });
      };
      return openManagement('rooms').then(function () {
        return waitFor('the Rooms card', function () { return $('[data-room-school=NES]') && $('#room-new'); });
      }).then(function () {
        $('[data-room-school=NES]').click();
        return waitFor('NES chosen with no list', function () { return $('[data-room-school=NES].on') && $('#roomsfree'); });
      }).then(function () {
        check(/free text/.test($('[data-room-school=NES]').textContent), 'NES is not free text to begin with: ' + $('[data-room-school=NES]').textContent);
        type($('#room-new'), 'Room 101');
        $('[data-room-add-one]').click();
        check($('[data-room-newrow="Room 101"]'), 'the room was not added below');
        check($('#mgstate').textContent === 'Not saved yet', 'the bar says: ' + $('#mgstate').textContent);
        type($('#room-paste'), 'Lab 1\nroom 101\nRoom 102');
        $('[data-room-add-many]').click();
        check($('[data-room-newrow="Lab 1"]') && $('[data-room-newrow="Room 102"]') && !$('[data-room-newrow="room 101"]'), 'the pasted rooms: ' + $$('[data-room-newrow]').map(function (r) { return r.getAttribute('data-room-newrow'); }).join(', '));
        check(/is on the list already/.test(toasts()), 'a repeated name was not said: ' + toasts());
        return saveIt(/Save 3 changes to NES.s list\?/);
      }).then(function () {
        return waitFor('the three rooms on the list', function () { return $('[data-room-row="Room 101"]') && $('[data-room-row="Lab 1"]') && $('[data-room-row="Room 102"]') && !$('[data-room-newrow]'); });
      }).then(function () {
        check(/3 rooms/.test($('[data-room-school=NES]').textContent), 'the chip says: ' + $('[data-room-school=NES]').textContent);
        type($('[data-room-name="Room 102"]'), 'Room 103');
        check($('#mgstate').textContent === 'Not saved yet', 'a rename is not marked unsaved');
        return saveIt(/Room 103/);
      }).then(function () {
        return waitFor('the renamed room', function () { return $('[data-room-row="Room 103"]') && !$('[data-room-row="Room 102"]'); });
      }).then(function () {
        $('[data-room-off="Room 101"]').click();
        check(/Will come off the list/.test($('[data-room-row="Room 101"]').textContent), 'the row does not say it will come off');
        return saveIt(/Take .Room 101. off the list/);
      }).then(function () {
        return waitFor('Room 101 off the list', function () { var r = $('[data-room-row="Room 101"]'); return r && /Off the list/.test(r.textContent); });
      }).then(function () {
        $('[data-rooms-history]').click();
        return waitFor('the Rooms at NES rows in the Log', function () { return $$('tr[data-tx]').filter(function (r) { return /Rooms at NES/.test(r.textContent); }).length >= 3; }, 12000);
      }).then(function () {
        var rows = $$('tr[data-tx]').filter(function (r) { return /Rooms at NES/.test(r.textContent) && r.querySelector('[data-undo]'); });
        check(rows.length >= 3, 'a Rooms Log row has no Undo button (' + rows.length + ' with one)');
        rows[0].querySelector('[data-undo]').click(); // the newest: taking Room 101 off
        return waitFor('the Undo preview', function () { var m = $('.modal'); return m && /^Undo /.test(($('.modal h2') || {}).textContent || '') && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return untilRooms(function (st) { return st.rooms.some(function (r) { return r.room === 'Room 101' && r.inUse; }); });
      }).then(function (st) {
        var on = st.rooms.filter(function (r) { return r.inUse; }).map(function (r) { return r.room; }).sort();
        check(on.join('|') === 'Lab 1|Room 101|Room 103', 'the list after the Undo: ' + on.join(', '));
        return 'NES list: ' + on.join(', ');
      });
    }),
    step('Room picker: a school with a list offers it in the room box (type to filter, ArrowDown and Enter pick); a room off the list is refused with a message, and an admin adds it right there', function () {
      var serial;
      return srvv('searchList', 'NES').then(function (L) {
        serial = L.devices.filter(function (d) { return d.school === 'NES' && d.role === 'spare'; })[0].serial;
        return openDevicePage(serial, '[data-edit=room]');
      }).then(function () {
        $('[data-edit=room]').click();
        return waitFor('the room box', function () { return $('#ev'); });
      }).then(function (box) {
        check(box.getAttribute('role') === 'combobox', 'the room box is not a combobox');
        type(box, '10');
        var opts = $$('#ev-list .opt').map(function (o) { return o.textContent; });
        check(opts.join('|') === 'Room 101|Room 103', 'typing "10" offers: ' + opts.join(', '));
        key(box, 'ArrowDown');
        key(box, 'Enter');
        check(box.value === 'Room 103', 'ArrowDown then Enter picked "' + box.value + '"');
        check(/On NES.s list/.test($('#ev-hint').textContent), 'the hint says: ' + $('#ev-hint').textContent);
        check($('.modal'), 'Enter on a pick closed the dialog');
        type(box, 'Room 999');
        check(/not on NES.s list of rooms/.test($('#ev-hint').textContent) && $('#ev-hint [data-room-add]'), 'the hint for an off-list room: ' + $('#ev-hint').textContent);
        $('.modal #ok').click();
        return waitFor('the refusal', function () { return !$('.modal') && /not on NES.s list of rooms, so nothing was written/.test(toasts()); }, 10000);
      }).then(function () {
        return srvv('devicePage', serial).then(function (d) {
          check(!d.record.room, 'the off-list room was written: ' + d.record.room);
          var add = $('.toast [data-room-add]');
          check(add, 'the refusal has no "Add it to the list" for an admin');
          add.click();
          return waitFor('the room added', function () { return /is on NES.s list/.test(toasts()); }, 10000);
        });
      }).then(function () {
        $('[data-edit=room]').click();
        return waitFor('the room box again', function () { return $('#ev'); });
      }).then(function (box) {
        type(box, 'room 999');
        $('.modal #ok').click();
        return waitFor('Room 999 saved', function () { return !$('.modal') && /^Room 999/.test(dd('Room') || ''); }, 12000);
      }).then(function () {
        return 'picked Room 103, refused Room 999, added it, saved it';
      });
    }),
    step('An assigned device has no room: its page shows the Room Edit button disabled with the note and nothing opens; giving a spare that holds a room to a person says the room will be cleared before any wait, and Cancel writes nothing', function () {
      var spare, assigned;
      return srvv('searchList', 'NPS').then(function (L) {
        assigned = L.devices.filter(function (d) { return d.role === 'assigned' && d.person; })[0].serial;
        spare = L.devices.filter(function (d) { return d.role === 'spare' && !d.person; })[0].serial;
        return openDevicePage(assigned, '[data-edit=room]');
      }).then(function () {
        var b = $('[data-edit=room]');
        check(b.disabled, 'the Edit button for the room is not disabled');
        check($('#roomNone') && /An assigned device has no room\./.test($('#roomNone').textContent), 'the note is missing: ' + dd('Room'));
        b.click();
        check(!$('.modal'), 'a dialog opened for the room of an assigned device');
        return srvv('editDevice', spare, { room: 'Store room' }, {});
      }).then(function (r) {
        check(r && r.ok, 'the spare did not take a room: ' + JSON.stringify(r));
        return openDevicePage(spare, '[data-a=assign]');
      }).then(function () {
        check(/Store room/.test(dd('Room') || ''), 'the spare does not show its room: ' + dd('Room'));
        $('[data-a=assign]').click();
        return waitFor('picker', function () { return $('#pq'); });
      }).then(function (box) {
        type(box, 'gasly');
        key(box, 'Enter');
        return waitFor('the room question', function () {
          keepOthersSoon();
          var m = $('.modal');
          return m && /room will be cleared/i.test(m.textContent) && m.querySelector('#no');
        }, 8000);
      }).then(function (no) {
        check(/Store room/.test($('.modal').textContent), 'the question does not name the room: ' + $('.modal').textContent);
        check(!$('.btn.pending'), 'a wait was already running while the question was open');
        no.click();
        return waitFor('the dialog gone', function () { return !$('.modal'); }, 5000);
      }).then(function () {
        return srvv('devicePage', spare);
      }).then(function (d) {
        check(d.record.room === 'Store room' && d.record.role === 'spare' && !d.record.person, 'Cancel wrote something: ' + d.record.role + ' ' + d.record.person + ' ' + d.record.room);
        return 'disabled with the note; the question named the room; Cancel wrote nothing';
      });
    }),
    step('The strip at the top names the device and the change, keeps counting when the Network card arrives late, and Click to undo in it writes nothing', function () {
      var serial, writes, btn, card;
      callsClear();
      return finishWith(srvv('searchList', 'NPS').then(function (l) {
        var d = l.devices.filter(function (x) { return x.school === 'NPS' && x.role === 'assigned' && x.person; })[0];
        check(d, 'no assigned device at NPS');
        serial = d.serial;
        callRule({ name: 'network', delay: 5000 });
        return openDevicePage(serial, '[data-a=unassign]');
      }).then(function () {
        writes = callCount('unassignDevice');
        btn = $('[data-a=unassign]'); card = $('#netcard') && $('#netcard').innerHTML;
        btn.click();
        return waitFor('the countdown in the strip', function () { return $('#pend [data-pend-undo]') && btn.classList.contains('pending'); }, 6000);
      }).then(function () {
        var strip = $('#pend');
        check(!strip.hidden && strip.textContent.indexOf(serial) >= 0, 'the strip does not name ' + serial + ': ' + strip.textContent);
        check(/Unassigned/.test(strip.textContent) && /Saves in \d+ s/.test(strip.textContent) && /Click to undo/.test(strip.textContent), 'the strip does not say the change and the wait: ' + strip.textContent);
        check(getComputedStyle(strip).position === 'sticky', 'the strip is not kept in view');
        return waitFor('the Network card', function () { return $('#netcard') && $('#netcard').innerHTML !== card; }, 8000);
      }).then(function () {
        check(document.contains(btn) && btn.classList.contains('pending'), 'the Network card redrew the page and took the countdown off its button');
        check($('#pend [data-pend-undo]'), 'the strip lost the countdown when the Network card arrived');
        $('#pend [data-pend-undo]').click();
        return wait(300);
      }).then(function () {
        check($('#pend').hidden, 'the strip is still there after Click to undo');
        check(!$('.btn.pending') && $('[data-a=unassign]').textContent === 'Unassign', 'the button did not get its own label back: ' + $('[data-a=unassign]').textContent);
        check(/Cancelled .*nothing was written/.test(toasts()), 'no word that nothing was written: ' + toasts());
        return wait(11000);
      }).then(function () {
        check(callCount('unassignDevice') === writes, 'something was written after Click to undo');
        return 'named ' + serial + ', stayed through the Network card, undo wrote nothing';
      }), callsClear);
    }),
    step('A change whose answer never came stays in the strip as "Not confirmed": Check says it was not saved when the record is unchanged, and that it was saved when it was', function () {
      var undo = fastTimers({ 60000: 3000 }), first, second;
      function lost(serial, save) {
        callsClear();
        callRule({ name: 'unassignDevice', nth: 1, drop: true });
        return openDevicePage(serial, '[data-a=unassign]').then(function () {
          var n = callCount('unassignDevice');
          $('[data-a=unassign]').click();
          return waitFor('the dropped call', function () { return callCount('unassignDevice') > n; }, 15000);
        }).then(function () { return save ? srvv('unassignDevice', serial, {}) : null; }).then(function () {
          return waitFor('Not confirmed in the strip', function () { return /Not confirmed/.test($('#pend').textContent) && $('#pend [data-lost-check]'); }, 15000);
        }).then(function (b) {
          check($('#pend').textContent.indexOf(serial) >= 0, 'the strip does not name ' + serial + ': ' + $('#pend').textContent);
          check(!/was not saved/.test($('#pend').textContent), 'the strip said "not saved" before it asked the server');
          check(/Not confirmed/.test(toasts()), 'no message names it: ' + toasts());
          b.click();
          return waitFor('the answer', function () { var s = $('#pend [data-lost-says]'); return s && !/Asking/.test(s.textContent) && s.textContent; }, 8000);
        });
      }
      return finishWith(srvv('searchList', 'NPS').then(function (l) {
        var ds = l.devices.filter(function (x) { return x.school === 'NPS' && x.role === 'assigned' && x.person; });
        check(ds.length > 6, 'too few assigned devices at NPS');
        first = ds[4].serial; second = ds[5].serial;
        return lost(first, false);
      }).then(function (says) {
        check(/was not saved/.test(says), 'the record did not change, and the check said: ' + says);
        $('#pend [data-lost-dismiss]').click();
        check($('#pend').hidden, 'Dismiss left the strip on the page');
        return lost(second, true);
      }).then(function (says) {
        check(/it was saved/.test(says) && !/was not saved/.test(says), 'the record changed, and the check said: ' + says);
        $('#pend [data-lost-dismiss]').click();
        return 'unchanged -> "not saved", changed -> "it was saved"';
      }), function () { undo(); callsClear(); });
    }),
    step('A class hand-out at a realistic pace: 40 Chromebooks scanned to 40 students, one after another, all 40 are saved and any that is not is named on the screen', function () {
      return handOut('FXHA', 40, 1500, 3500, 0);
    }),
    step('A class hand-out as fast as a person can go: 40 more, each scanned before the last one\u2019s wait is over, all 40 are saved and any that is not is named on the screen', function () {
      return handOut('FXHB', 40, 600, 1500, 40).then(function (note) {
        check(/Saved now: [^|]* You started another change/.test(handOutSaid), 'the page never said it saved a change at once when the next one was started');
        return note;
      });
    })
  ];

  // ?selftest=shot-<name>: no checks, just puts the page in one state and stops there, for a
  // screenshot (see app/README.md). Names: bulk, search, filtered, audit, log, import, importtypes, importreview, importroster, status, exports, archive, device,
  // omnibox (device and omnibox also need ?q=<serial>).
  var shot = (/[?&]selftest=shot-([a-z]+)/.exec(location.search) || [])[1];
  // A server function called directly, to set up what a step looks at (T68): the same /run/<name> the page's own calls use.
  // The summer wizard's six steps; step 0 (the school calendar, T76) is a card of its own.
  function six() { return $$('.sstep').filter(function (c) { return c.getAttribute('data-step') !== 'calendar'; }); }
  // T76: a calendar file picked in the browser (read with FileReader), the way a technician's "Choose file" does it.
  function chooseCalFile(text, name) {
    var input = $('#calfile'), dt = new DataTransfer();
    dt.items.add(new File([text], name, { type: 'text/csv' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  // The real 2026-27 calendar (fixtures/school-calendar-2026-27.csv) inside a whole AI answer, with note and early-dismissal rows.
  var CAL_ANSWER = 'Here is the file:\n\ncsv\ndate,end,kind,name,school\n2026-09-01,,first-day,First day of school,\n2026-09-07,,no-school,Labor Day,\n2026-09-09,,no-school,Primary Day,\n' +
    '2026-09-11,,note,Rosh Hashanah,\n2026-10-12,,no-school,Indigenous Peoples/Columbus Day,\n2026-11-03,,no-students,Election Day (staff PD),\n2026-11-10,,early-dismissal,Parent-teacher conferences,\n' +
    '2026-11-11,,no-school,Veterans Day,\n2026-11-25,2026-11-27,no-school,Thanksgiving recess,\n2026-12-23,2027-01-01,no-school,Holiday recess,\n2027-01-18,,no-school,MLK Jr. Day,\n' +
    '2027-02-15,2027-02-19,no-school,Winter break,\n2027-03-26,,no-school,Good Friday,\n2027-04-19,2027-04-23,no-school,Spring recess,\n2027-05-31,,no-school,Memorial Day,\n' +
    '2027-06-14,,note,Seniors graduation,\n2027-06-18,,last-day,Last day of school,\n2027-06-21,,no-school,Juneteenth,\n2027-06-22,2027-06-24,make-up,Emergency make-up days,\n\n' +
    '1. NEEDS YOUR EYES\nnone\n2. SCHOOL DAYS\n180';
  function srv(fn, args) {
    return fetch('/run/' + encodeURIComponent(fn), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args || []) })
      .then(function (r) { return r.json(); }).then(function (r) { check(r.ok, fn + ' failed: ' + JSON.stringify(r)); return r.value; });
  }
  // Preview only (preview/server.js): one made-up fact into a nightly copy, as a night's copy would have written it.
  function fake(name, arg) {
    return fetch('/fake/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(arg || {}) }).then(function (r) { return r.json(); });
  }
  // The same call with the arguments one after another, as google.script.run takes them (T67 and T69 steps use this).
  function srvv(fn) { return srv(fn, Array.prototype.slice.call(arguments, 1)); }
  // n Chromebooks that can hold a room (an assigned device has none, owner decision 2026-12-28), as serials: what a room run changes and Google Admin knows.
  function roomHolders(n) {
    return srvv('searchList', '').then(function (L) {
      var list = L.devices.filter(function (d) { return d.school && d.role !== 'assigned' && /chrome/i.test(d.kind || ''); }).slice(0, n).map(function (d) { return d.serial; });
      check(list.length === n, 'only ' + list.length + ' Chromebooks can hold a room, not ' + n);
      return list;
    });
  }
  // Calls through the page's google.script.run that a step can delay, fail or drop (review 2). The first use puts a pass-through proxy over
  // google.script.run; callsClear() ends the rules a step made. nth counts the calls of that name made after the rule was made (1 = the next).
  var CALL = { n: {}, rules: [], on: false };
  function callsOn() {
    if (CALL.on) return;
    CALL.on = true;
    var real = window.google.script.run;
    window.google.script.run = (function make(ok, fail) {
      return new Proxy({}, { get: function (_, name) {
        if (name === 'withSuccessHandler') return function (f) { return make(f, fail); };
        if (name === 'withFailureHandler') return function (f) { return make(ok, f); };
        return function () {
          var args = Array.prototype.slice.call(arguments), n = CALL.n[name] = (CALL.n[name] || 0) + 1;
          var rule = CALL.rules.filter(function (x) { return x.name === name && (!x.nth || x.nth === n - x.base); })[0] || {};
          if (rule.drop) return;
          var later = function (f) { if (rule.delay) setTimeout(f, rule.delay); else f(); };
          if (rule.fail) { later(function () { var e = new Error(rule.fail); e.name = 'ScriptError'; if (fail) fail(e); }); return; }
          var r = real;
          r = r.withSuccessHandler(function (v) { later(function () { if (ok) ok(rule.patch ? rule.patch(v) : v); }); }).withFailureHandler(function (e) { later(function () { if (fail) fail(e); }); });
          r[name].apply(r, args);
        };
      } });
    })(null, null);
  }
  /** @param {{name: string, nth: (number|undefined), delay: (number|undefined), fail: (string|undefined), drop: (boolean|undefined), patch: (function(Object): Object|undefined)}} r patch: changes the answer before the page sees it */
  function callRule(r) { callsOn(); r.base = CALL.n[r.name] || 0; CALL.rules.push(r); return r; }
  function callCount(name) { return CALL.n[name] || 0; }
  function callsClear() { CALL.rules = []; }
  // A step's cleanup runs whether it passed or failed.
  function finishWith(p, fn) { return p.then(function (v) { fn(); return v; }, function (e) { fn(); throw e; }); }
  // The page's own long waits (60 s, 6.5 min, 2 min) cut to seconds, so a timeout can be seen without waiting for it. Returns the function that puts the clock back.
  function fastTimers(map) {
    var real = window.setTimeout;
    window.setTimeout = function (f, ms) { var a = Array.prototype.slice.call(arguments); if (map[ms]) a[1] = map[ms]; return real.apply(window, a); };
    return function () { window.setTimeout = real; };
  }
  // The modal on top (a question can open over a form).
  function topModal() { var m = $$('.modal'); return m[m.length - 1] || null; }
  // The Undo preview of one transaction, opened from the Log tab by searching for its serial.
  function openUndo(serial, txId) {
    $('[data-tab=log]').click();
    return waitFor('the Log box', function () { return $('#logq') && $('#logcount'); }).then(function () {
      var box = $('#logq');
      box.value = serial;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return waitFor('the Undo button of ' + txId, function () { return $('[data-undo="' + txId + '"]'); }, 12000);
    }).then(function (b) {
      b.click();
      return waitFor('the Undo preview', function () { var m = $('.modal'); return m && /^Undo /.test(($('.modal h2') || {}).textContent || '') && m.querySelector('#no'); });
    });
  }
  function chooseSchool(v) { var sel = $('#school'); if (sel && sel.value !== v) { sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); } }
  // Asks the server for a device's page until the test holds (the answer to a click arrives a moment after the click).
  function untilDevice(serial, test) {
    var tries = 0;
    return (function poll() {
      return srvv('devicePage', serial).then(function (d) {
        if (test(d)) return d;
        if (++tries > 150) throw new Error('timed out waiting for ' + serial + ' to change');
        return wait(300).then(poll);
      });
    })();
  }
  // Search shows the list it last read: a device a step added through the server is in it after another school is picked and this one again.
  function reloadList() {
    var now = ($('#school') || {}).value || 'All', other = now === 'All' ? 'NPS' : 'All';
    type($('#q'), ''); // an earlier search would leave no rows to wait for
    chooseSchool(other);
    return waitFor('the other list', function () { return $('#school').value === other && $$('#results tbody tr').length; }, 15000).then(function () {
      chooseSchool(now);
      return waitFor('the list again', function () { return $('#school').value === now && $$('#results tbody tr').length; }, 15000);
    });
  }
  // A class hand-out (the page's busiest use): `count` Chromebooks added as spares, each scanned and given to one student the way a technician at a cart would:
  // scan the serial, click Assign..., type the student, press Enter, answer anything the page asks, scan the next. The server answers as slowly as
  // Apps Script does (list 2.3 s, questions 1.7 s, the device page 1.5 s, the write 2.6 s). `typing` and `handover` are the technician's own times in ms.
  // At the end every device must be in the record with its student, and a device that is not must have been named on the screen (a message or the strip).
  var handOutSaid = '';
  function handOut(tag, count, typing, handover, skipKids) {
    var serials = [], kids = [], lines = [], i = 0, said = '';
    function look() { said += ' | ' + toasts() + ' | ' + $$('#pend .prow.lost').map(function (r) { return r.textContent; }).join(' | '); handOutSaid = said; } // what was said, not the routine rows of the strip
    function one() {
      if (i >= count) return null;
      var X = serials[i], P = kids[i]; i++;
      var box = $('#q') || $('#look');
      type(box, X); key(box, 'Enter');
      return waitFor('the page of ' + X, function () { look(); return $('.serial-big') && $('.serial-big').textContent === X && $('[data-a=assign]'); }, 30000).then(function () { return wait(300); }).then(function () {
        $('[data-a=assign]').click();
        return waitFor('the picker', function () { return $('#pq'); }, 10000);
      }).then(function () { return wait(typing); }).then(function () {
        type($('#pq'), P.email); key($('#pq'), 'Enter');
        var end = Date.now() + handover;
        return (function watch() {
          look();
          var m = $('.modal'); if (m && m.querySelector('.btn.pri')) m.querySelector('.btn.pri').click();
          return Date.now() < end ? wait(100).then(watch) : null;
        })();
      }).then(one);
    }
    callsClear();
    [['searchList', 2300], ['askFirst', 1700], ['devicePage', 1500], ['assignDevice', 2600], ['network', 2200], ['auditList', 6000]].forEach(function (r) { callRule({ name: r[0], delay: r[1] }); });
    return finishWith(srvv('searchList', '').then(function (all) {
      var has = {}; all.devices.forEach(function (d) { if (d.person) has[d.person] = true; });
      var st = all.people.filter(function (p) { return p.role === 'student' && p.school === 'NPS' && !p.suspended; });
      st = st.filter(function (p) { return !has[p.email]; }).concat(st.filter(function (p) { return has[p.email]; }));
      kids = st.slice(skipKids, skipKids + count);
      check(kids.length === count, 'only ' + kids.length + ' students at NPS');
      var adds = [];
      for (var k = 1; k <= count; k++) { serials.push(tag + (k < 10 ? '00' : '0') + k); adds.push(srvv('addDevice', { serial: serials[k - 1], school: 'NPS', role: 'spare', model: 'Dell 3120' })); }
      return Promise.all(adds);
    }).then(function (rs) {
      rs.forEach(function (r, k) { check(r && r.ok, serials[k] + ' was not added: ' + (r && r.message)); });
      $('[data-tab=search]').click();
      return waitFor('the Search box', function () { return $('#q') || $('#look'); });
    }).then(one).then(function () { // the technician has scanned the last one: the page finishes the rest, and a question still open is answered as before
      var end = Date.now() + 240000;
      return (function finish() {
        look();
        var m = $('.modal'); if (m && m.querySelector('.btn.pri')) m.querySelector('.btn.pri').click();
        return Date.now() < end && $$('#pend .prow:not(.lost)').length ? wait(100).then(finish) : null;
      })();
    }).then(function () { return wait(3000); }).then(function () { look(); return srvv('searchList', ''); }).then(function (all) {
      var by = {}; all.devices.forEach(function (d) { by[d.serial] = d.person; });
      var unsaved = serials.filter(function (s, k) { return by[s] !== kids[k].email; });
      var unnamed = unsaved.filter(function (s) { return said.indexOf(s) < 0; });
      check(!unsaved.length, unsaved.length + ' of ' + count + ' hand-outs are not in the record (' + unsaved.slice(0, 5).join(', ') + '), and ' + unnamed.length + ' of those were never named on the screen');
      check($('#pend').hidden, 'the strip still shows something after every change was saved: ' + $('#pend').textContent);
      return count + ' of ' + count + ' saved';
    }), callsClear);
  }
  // After Enter in the person picker the page asks the server what the person holds (a round trip) before any question. A question "X already has ..." that
  // comes within three seconds is answered "They keep both", as the steps did when the page worked it out from its own list.
  function keepOthersSoon() {
    var until = Date.now() + 3000;
    (function poll() {
      var m = $('.modal'), keep = m && /already has/.test(m.textContent) && m.querySelector('#kp');
      if (keep) { keep.click(); return; }
      if (Date.now() < until) setTimeout(poll, 50);
    })();
  }
  // A device's page from Search: the serial typed, Enter.
  function openDevicePage(serial, button) {
    $('[data-tab=search]').click();
    return waitFor('search box', function () { return $('#q'); }).then(function (q) {
      type(q, serial);
      key(q, 'Enter');
      return waitFor('the page of ' + serial, function () { return $(button) && $('.serial-big') && $('.serial-big').textContent === serial; }, 15000);
    });
  }
  // The Open button of one file in Management → Import's folder list, by the file's name.
  function impFileBtn(name) {
    return $$('[data-imp-file]').filter(function (b) { return b.closest('tr').firstChild.textContent === name; })[0] || null;
  }
  function openManagement(sub) {
    $('[data-tab=management]').click();
    return waitFor(sub + ' button', function () { return $('[data-mgmt=' + sub + ']'); }).then(function (b) { b.click(); });
  }
  // README screenshots leave out the cards that show network addresses, access-point names or the tool account.
  // A card's title: its h3 without the small grey source note (<span class="src">).
  function cardTitle(h) { return (h.firstChild && h.firstChild.nodeType === 3 ? h.firstChild.textContent : h.textContent).trim(); }
  function dropCards(titles) {
    $$('.card, .mg-sec').forEach(function (c) { var h = c.querySelector('h3'); if (h && titles.indexOf(cardTitle(h)) >= 0) c.remove(); });
  }
  // Opens Add equipment on the Search page and fills it in the way a technician would: a serial, a room, a model and a MAC Meraki knows.
  function fillEquipForm(serial) {
    return waitFor('Add equipment button', function () { return $('[data-equip-add]'); }).then(function (b) {
      chooseSchool('NPS');
      b.click();
      return waitFor('the form', function () { return $('#eq-serial') && $('#eq-mac'); });
    }).then(function () {
      type($('#eq-serial'), serial); type($('#eq-room'), 'Library'); type($('#eq-model'), 'HP LaserJet M404');
      type($('#eq-mac'), '02:f1:ee:00:00:01');
      return waitFor('the name filled in', function () { return $('#eq-name').value; });
    });
  }
  var SHOTS = {
    // &sel=<data-sel-key> picks another role button (default role:NPS:spare). The selection list is a box that scrolls after about six rows, and a
    // screenshot hides the scrollbar, so the README picture selects a group small enough to show whole (role:NHS:spare, 4 devices).
    bulk: function () {
      var key = decodeURIComponent((/[?&]sel=([^&]*)/.exec(location.search) || [])[1] || 'role:NPS:spare');
      return openManagement('bulk').then(function () {
        return waitFor('buttons', function () { return $('[data-sel-key="' + key + '"]'); });
      }).then(function () {
        $('[data-sel-key="' + key + '"]').click();
        return waitFor('spares', function () { return $('[data-sel-key="' + key + '"]').classList.contains('on') && selected() > 0; });
      }).then(function () {
        var sel = $('#bact'); sel.value = 'room'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        return waitFor('room box', function () { return $('#bval'); });
      }).then(function (v) {
        type(v, 'B12');
        $('[data-bulk-preview]').click();
        return waitFor('run button', function () { return $('[data-bulk-run]'); });
      });
    },
    search: function () {
      return waitFor('rows', function () { return $$('#results tbody tr').length; }).then(function () {
        chooseSchool('NPS');
        return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; });
      }).then(function () {
        type($('#q'), 'pro 14');
        return waitFor('deleted group', function () { return $('#deletedGroup'); });
      }).then(function () { return waitFor('marks', function () { return $('#results .lvl.mk'); }, 20000); });
    },
    // Search with the Audit's marks on several rows: the class cart --showcase names Cart 204-1, 204-2...
    searchflags: function () {
      return waitFor('rows', function () { return $$('#results tbody tr').length; }).then(function () {
        chooseSchool('NPS');
        return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; });
      }).then(function () {
        return waitFor('marks', function () { return $('#results .lvl.mk'); }, 20000);
      }).then(function () {
        type($('#q'), 'cart 204');
        return waitFor('the cart', function () { var n = $$('#results tbody tr').length; return n > 5 && n < 20; });
      });
    },
    audit: function () {
      $('[data-tab=audit]').click();
      return waitFor('findings', function () { return $$('[data-fix]').length; }).then(function () { chooseSchool('NPS'); return waitFor('NPS findings', function () { return $$('[data-fix]').length; }); }).then(function () {
        // &keep=<id prefix>,<id prefix>… keeps only those findings on screen (the README picture shows four kinds, not all 13)
        var keep = (/[?&]keep=([^&]+)/.exec(location.search) || [])[1];
        if (keep) {
          var ids = decodeURIComponent(keep).split(',');
          var cut = function () { $$('table.gt tr[data-af]').forEach(function (r) { if (!ids.some(function (id) { return r.getAttribute('data-af').indexOf(id) === 0; })) r.remove(); }); };
          cut();
          new MutationObserver(cut).observe(document.querySelector('main'), { childList: true, subtree: true }); // the page redraws as the lists arrive
        }
        // &more=1 opens More… (the other ways to hide) on the first finding
        if (/[?&]more=1/.test(location.search) && $('[data-more]')) $('[data-more]').click();
        // &aq=<text> types it into the Audit search box (for app-vs-demo comparisons of the same findings)
        var aq = (/[?&]aq=([^&]+)/.exec(location.search) || [])[1]; if (!aq) return;
        var box = $('#auditq'); box.value = decodeURIComponent(aq); box.dispatchEvent(new Event('input', { bubbles: true })); return wait(300);
      });
    },
    log: function () {
      $('[data-tab=log]').click();
      return waitFor('log rows', function () { return $$('tbody tr').length > 3; });
    },
    import: function () {
      return openManagement('import').then(function () {
        return waitFor('type cards', function () { return $('[data-imp-type=devices]'); });
      }).then(function (c) {
        c.click();
        return waitFor('file list', function () { return impFileBtn('new-devices-sample.csv'); });
      }).then(function (b) {
        b.click();
        return waitFor('import preview', function () { return $('[data-imp-run]'); });
      });
    },
    // The Import wizard's first page (the four types), a review with problem rows and a roster compare
    // (?selftest=shot-importtypes, shot-importreview, shot-importroster).
    importtypes: function () {
      return openManagement('import').then(function () { return waitFor('type cards', function () { return $$('[data-imp-type]').length === 4; }); });
    },
    importreview: function () {
      return openManagement('import').then(function () { return waitFor('type cards', function () { return $('[data-imp-type=assignments]'); }); }).then(function (c) {
        c.click();
        return waitFor('file box', function () { return $('#impcsv'); });
      }).then(function (box) {
        box.value = 'Action,Serial,Email,ID,Name,Grade\nassign,FX0SRET,mchilton33@nssk12.org,999570,,\nassign,FX1XDZU,npiquetjr33@nssk12.org,,,\nassign,FXP0BRW,ghost77@nssk12.org,,,\nadd,FXW6W40,mchilton33@nssk12.org,,,';
        $('[data-imp-preview]').click();
        return waitFor('review', function () { return $('[data-imp-run]') && /FXP0BRW/.test($('main').textContent); });
      });
    },
    importroster: function () {
      return openManagement('import').then(function () { return waitFor('type cards', function () { return $('[data-imp-type=students]'); }); }).then(function (c) {
        c.click();
        return waitFor('file box', function () { return $('#impcsv'); });
      }).then(function (box) {
        box.value = 'Student_Number,Last_Name,First_Name,Grade,School,Email\n999570,Chilton,Max,7,NPS,mchilton33@nssk12.org\n999273,Piquet Jr.,Nelson,6,NPS,npiquetjr33@nssk12.org\n999888,Madeup,Mia,5,NPS,mmadeup@nssk12.org';
        $('[data-imp-preview]').click();
        return waitFor('compare', function () { return $('[data-imp-export]'); });
      });
    },
    status: function () {
      return openManagement('status').then(function () { return waitFor('status', function () { return $('#logsize'); }); }).then(function () { dropCards(['Services']); });
    },
    // The Add equipment form with a MAC typed and Meraki's name filled in (T63); equipedit: the same device saved, then its Edit equipment form.
    equip: function () { return fillEquipForm('FXPRN0002'); },
    equipedit: function () {
      return fillEquipForm('FXPRN0002').then(function () {
        $('.modal #ok').click();
        return waitFor('the device page', function () { return $('.serial-big') && $('[data-equip-edit]') && $('#devName'); });
      }).then(function () {
        $('[data-equip-edit]').click();
        return waitFor('the Edit form', function () { return $('#eq-room') && !$('#eq-serial'); });
      });
    },
    device: function () {
      return waitFor('device page', function () { return $('.serial-big, h2'); }).then(function () {
        return waitFor('network card loaded', function () { return $$('.card').some(function (c) { var h = c.querySelector('h3'); return h && cardTitle(h) === 'Network' && !c.querySelector('.shimmer'); }); });
      }).then(function () { dropCards(['Network']); return wait(600); }).then(function () { dropCards(['Network']); });
    },
    // Search with the greyed groups under the list: Filtered out (other schools, other groups) and Deleted (--showcase has deleted Pro 14s).
    filtered: function () {
      return waitFor('rows', function () { return $$('#results tbody tr').length; }).then(function () {
        chooseSchool('NPS');
        return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; });
      }).then(function () {
        type($('#q'), 'pro 14');
        return waitFor('groups', function () { return $('#foGroup') && $('#deletedGroup'); }, 15000);
      });
    },
    // A device page with the look-up box's suggestions open (needs ?q=<serial>).
    omnibox: function () {
      return waitFor('device page', function () { return $('#look') && $('[data-a]'); }).then(function () {
        var box = $('#look'); box.focus(); type(box, 'albon');
        return waitFor('suggestions', function () { return $('#ac [data-ac]'); }, 15000);
      });
    },
    // ?selftest=shot-mgmt&sub=<status|techs|...>: any Management page as it first opens (&school=NPS opens that school on Schools).
    mgmt: function () {
      var sub = (/[?&]sub=([a-z]+)/.exec(location.search) || [])[1] || 'status';
      return openManagement(sub).then(function () { return waitFor(sub + ' loaded', function () { return !$('main .shimmer'); }, 20000); })
        .then(function () { var pick = (/[?&]school=([A-Z]+)/.exec(location.search) || [])[1]; var b = pick && $('[data-school-pick=' + pick + ']'); if (b) b.click(); }); // &school=NPS: the Schools page with that school open
    },
    // The change strip while a change counts down: Unassign on a device page (?selftest=shot-pending&q=<serial>). The strip's seconds
    // keep running, so take it with a short --virtual-time-budget (8000): the screenshot falls inside the 10-second wait.
    pending: function () {
      return waitFor('device page', function () { return $('[data-a=unassign]'); }).then(function (b) {
        b.click();
        return waitFor('the strip', function () { return $('#pend .prow') && $('[data-pend-undo]'); });
      });
    },
    // Management → Rooms with NPS's list filled in and saved (?selftest=shot-rooms).
    rooms: function () {
      return openManagement('rooms').then(function () {
        return waitFor('the Rooms card', function () { return $('[data-room-school=NPS]') && $('#room-paste'); });
      }).then(function () {
        $('[data-room-school=NPS]').click();
        return waitFor('NPS chosen', function () { return $('[data-room-school=NPS].on') && $('#room-paste'); });
      }).then(function () {
        type($('#room-paste'), 'Room 101\nRoom 102\nRoom 103\nRoom 204\nRoom 205\nLibrary\nGym');
        $('[data-room-add-many]').click();
        $('[data-rooms-save]').click();
        return waitFor('the preview', function () { var m = $('.modal'); return m && m.querySelector('#roomslines') && m.querySelector('#ok') && !m.querySelector('#ok').disabled ? m.querySelector('#ok') : null; }, 10000);
      }).then(function (ok) {
        ok.click();
        return waitFor('the list saved', function () { return !$('.modal') && $('[data-room-row="Room 204"]') && !$('[data-room-newrow]'); }, 10000);
      });
    },
    about: function () { $('[data-tab=about]').click(); return waitFor('about', function () { return $('#about'); }); },
    flags: function () { return openManagement('flags').then(function () { return waitFor('flags', function () { return $$('[data-flag-on]').length; }); }); },
    exports: function () { return openManagement('exports').then(function () { return waitFor('exports', function () { return $('[data-exports-save]'); }); }); },
    archive: function () {
      return openManagement('archive').then(function () { return waitFor('trim box', function () { return $('[data-lt-preview]'); }); }).then(function (b) {
        b.click();
        return waitFor('trim preview', function () { return $('.modal'); });
      });
    }
  };
  var shotSteps = shot && SHOTS[shot] ? [step('screenshot state: ' + shot, function () { return SHOTS[shot]().then(function () { return wait(400); }).then(function () { window.scrollTo(0, 0); }); })] : [];

  window.addEventListener('load', function () {
    // ?selftest=1&only=<words>: only the steps whose name holds the words (to look at one step while working on it; most steps expect what the ones before them left)
    var only = decodeURIComponent((/[?&]only=([^&]*)/.exec(location.search) || [])[1] || '');
    (shot ? shotSteps : steps.filter(function (s) { return !only || only.split('||').some(function (o) { return s.stepName.indexOf(o) >= 0; }); })).reduce(function (p, s) { return p.then(s); }, wait(300)).then(function () {
      if (shot) return;
      var pre = document.createElement('pre');
      pre.id = 'selftest';
      pre.textContent = 'SELFTEST\n' + out.join('\n') + '\nINFO virtual seconds used: ' + Math.round((Date.now() - T0) / 1000) + '\nPAGE ERRORS: ' + (errors.join(' | ') || 'none') + '\nSELFTEST END';
      document.body.appendChild(pre);
    });
  });
})();
