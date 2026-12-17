// Clicks through the real page in a browser and writes what happened into
// <pre id="selftest">. The preview server adds it only for /?selftest=1; it is
// never part of the Apps Script page. Run:
//   chrome --headless=new --virtual-time-budget=120000 --dump-dom "http://localhost:8787/?selftest=1"
(function () {
  'use strict';
  var out = [];
  var errors = [];
  window.addEventListener('error', function (e) { errors.push(String(e.message)); });
  function $(s) { return document.querySelector(s); }
  function $$(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }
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
    return function () {
      return Promise.resolve().then(fn).then(function (note) { out.push('PASS ' + name + (note ? ' (' + note + ')' : '')); },
        function (e) { out.push('FAIL ' + name + ': ' + e.message + ' [toasts: ' + toasts() + ']'); });
    };
  }
  function check(ok, msg) { if (!ok) throw new Error(msg); }
  function btnCount(b) { return Number(b.querySelector('.cnt').textContent); }
  function selected() { var m = /^(\d+) devices? selected/.exec(($('#bcount') || {}).textContent || ''); return m ? Number(m[1]) : 0; }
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
        check(/^Wrong class-year OU: FXHRBRU .*the class-year OU is NPS\/Students\/2034\. \(click to see it in the Audit\)$/.test(mk[0].title), 'tooltip: ' + mk[0].title);
        type($('#q'), 'FX8JMV8');
        var two = $$('#results tbody tr .lvl.mk').map(function (m) { return m.textContent + ':' + m.className.replace(/.*lvl-(\w+).*/, '$1'); });
        check(two.join(' ') === 'SW:fix Aa:check', 'FX8JMV8 marks: ' + two.join(' '));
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
        var keep = $('#kp');
        if (keep) keep.click();
        return wait(10500).then(function () {
          return waitFor('new user', function () { return dd('Assigned user') === who; }, 10000);
        }).then(function () { return who; });
      });
    }),
    step('Number on a role change: Role… → Library Loaner gets L-number', function () {
      $('[data-a=role]').click();
      return waitFor('role picker', function () { return $('#pq'); }).then(function (box) {
        type(box, 'library');
        key(box, 'Enter');
        return wait(10500).then(function () { return waitFor('number', function () { return /^L\d+/.test(dd('Loaner/station no.') || ''); }, 10000); });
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
    step('Send for repair with a loaner, then Back from repair', function () {
      $('[data-a=repair]').click();
      return waitFor('repair dialog', function () { return $('#prob'); }).then(function (box) {
        box.value = 'Screen cracked';
        var sel = $('#lnr');
        var picked = sel && sel.options.length > 1 ? (sel.selectedIndex = 1, sel.value) : '';
        $('.modal #ok').click();
        return wait(10800).then(function () { return waitFor('in repair banner', function () { return /In repair/.test($('main').textContent) && (picked || 'none'); }, 10000); });
      }).then(function (picked) {
        $('[data-a=back]').click();
        return wait(10800).then(function () {
          return waitFor('back', function () { return !/In repair/.test($('main').textContent) && $('[data-a=repair]'); }, 10000);
        }).then(function () { return 'loaner ' + picked; });
      });
    }),
    step('Deleted devices: Delete… on a device with an owner, then Search finds it in a Deleted group (serial part, owner name, reason, model, number); Enter opens it; Undelete brings it back (T47)', function () {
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
          check(/deleted \S+ by \S+; reason: lost: left on the bus; last known: Google Admin: /.test(log), 'the Undelete Log entry does not say when, why, by whom and what was last known: ' + log.slice(0, 300));
          $('[data-back]').click();
          return waitFor('search box', function () { return $('#q'); }).then(function (q) {
            type(q, home);
            key(q, 'Enter');
            return waitFor('the first device again', function () { return $('[data-edit=room]') && $('.serial-big').textContent === home; });
          }).then(function () { return n + ' ways to find it'; });
        });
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
      $('[data-edit=room]').click();
      return waitFor('room box', function () { return $('#ev'); }).then(function (box) {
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
        return wait(10800).then(function () { return waitFor('kiosk with its room', function () { return dd('Device role') === 'Kiosk' && /^Cafe/.test(dd('Room') || ''); }, 10000); });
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
    step('Log: one row per change (When, Technician, Action, Fields, Undo); a click opens its fields', function () {
      var heads = $$('main table.gt > thead th').map(function (th) { return th.textContent.replace(/[⠿▲▼]/g, '').trim(); }).join(', ');
      check(heads === 'When, Technician, Action, Fields, Undo', 'columns: ' + heads);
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
    step('Audit: the demo\'s columns; the Type filter keeps only Check, and Clear order and filters puts them back', function () {
      var heads = $$('main table.gt > thead th').map(function (th) { return th.textContent.replace(/[⠿▲▼]/g, '').trim(); }).join(', ');
      check(heads === 'Type, Finding, Devices, Details, Suggested fix, Hide', 'columns: ' + heads);
      var all = $$('main table.gt tr.tx').length;
      $('main table.gt [data-gf=type]').click();
      return waitFor('filter menu', function () { return $$('[data-gpop] [data-gonly]').length; }).then(function () {
        var opts = $$('[data-gpop] label').map(function (l) { return l.textContent; }).join(' | ');
        var only = $$('[data-gpop] label').filter(function (l) { return /^Check/.test(l.textContent); })[0];
        check(only, 'no Check in the menu: ' + opts);
        only.querySelector('[data-gonly]').click();
        return waitFor('only Check', function () { var r = $$('main table.gt tr.tx'); return r.length && r.length < all && r.every(function (x) { return x.querySelector('.tag').textContent === 'Check'; }) && r.length; });
      }).then(function (n) {
        document.body.click();
        $('[data-greset]').click();
        return waitFor('all again', function () { return $$('main table.gt tr.tx').length === all && !$('[data-greset]'); }).then(function () { return n + ' Check of ' + all; });
      });
    }),
    step('Audit: accept "Move to NPS/Students/2034" for FXHRBRU; after 7 s the finding is gone', function () {
      type($('#auditq'), 'FXHRBRU');
      return waitFor('the ou finding', function () {
        return $$('[data-fix]').filter(function (b) { return /^Move to NPS\/Students\/2034$/.test(b.textContent); })[0];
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
    step('Audit: the clean swap shows with "Swap them in the record"', function () {
      type($('#auditq'), 'FXXHMEV');
      return waitFor('swap finding', function () {
        return $$('[data-fix]').filter(function (b) { return b.textContent === 'Swap them in the record'; })[0];
      }).then(function () { return $('main tbody td:nth-child(2)').textContent.slice(0, 120); });
    }),
    step('Audit: a triangle swap shows as one finding; accepting it passes the three users round', function () {
      type($('#auditq'), 'FXJPRD6');
      return waitFor('triangle finding', function () {
        return $$('[data-fix]').filter(function (b) { return b.textContent === 'Triangle swap in the record'; })[0];
      }).then(function (b) {
        var text = b.closest('tr').textContent.slice(0, 100);
        b.click();
        return wait(7800).then(function () {
          return waitFor('triangle gone', function () {
            return !$$('[data-fix]').some(function (x) { return x.textContent === 'Triangle swap in the record'; }) && $('#auditq');
          }, 10000);
        }).then(function () {
          var t = text + ' … ' + toasts();
          type($('#auditq'), 'FXXHMEV');
          return waitFor('back to the swap', function () { return $('tr[data-af]'); }).then(function () { return t; });
        });
      });
    }),
    step('Audit: Details opens the row; Hide for this person… asks why, hides that check for the person, and Unhide in Hidden brings it back', function () {
      var prior = $('#auditq').value, label;
      type($('#auditq'), 'FXEVCMB');
      return waitFor('a person finding', function () { return $('tr[data-af^="leaver:"] [data-det]'); }).then(function (det) {
        label = det.closest('tr').children[1].textContent.slice(0, 60);
        det.click();
        return waitFor('details', function () { return $('tr.det [data-hide-person]'); });
      }).then(function (btn) {
        check($('[data-det][aria-expanded=true]').textContent === 'Hide details', 'Details did not turn into Hide details');
        btn.click();
        return waitFor('dialog', function () { var m = $('.modal'); return m && /Hide for this person\?/.test(m.textContent) && m.querySelector('#ok'); });
      }).then(function (ok) {
        ok.click();
        return waitFor('asks why', function () { return /Say why first/.test(toasts()); });
      }).then(function () {
        type($('#hp-note'), 'Selftest exception');
        $('.modal #ok').click();
        return waitFor('hidden', function () { return /Hidden for /.test(toasts()) && $('details.hid'); });
      }).then(function (hid) {
        check(!hid.open, 'the Hidden section should start closed');
        hid.open = true;
        return waitFor('in Hidden', function () {
          return $$('details.hid tr.tx').filter(function (r) { return /Hidden for this person on every device.*Selftest exception/.test(r.textContent); })[0];
        });
      }).then(function (row) {
        row.querySelector('[data-unhide]').click();
        return waitFor('back', function () { return /Back in the list/.test(toasts()) && !$$('details.hid tr').some(function (r) { return /Selftest exception/.test(r.textContent); }) && $('#auditq'); });
      }).then(function () { type($('#auditq'), prior); return label; });
    }),
    step('Audit: clicking a finding opens its evidence (copies and recent use)', function () {
      var row = $$('main tr[data-af]').filter(function (r) { var n = r.nextElementSibling; return !(n && n.classList.contains('det')); })[0];
      row.children[1].click();
      return waitFor('evidence', function () { var e = $('tr.det'); return e && /Google Admin|PDQ/.test(e.textContent) && /Recent use/.test(e.textContent) && e.textContent.slice(0, 90); });
    }),
    step('Audit: a student with no device; Assign… opens the device picker with spares first', function () {
      type($('#auditq'), 'no assigned device');
      return waitFor('no-device finding', function () {
        return $$('button[data-fix]').filter(function (b) { return b.textContent === 'Assign…'; })[0];
      }).then(function (btn) {
        btn.click();
        return waitFor('picker', function () { var p = $('#pl'); return p && $('#pl .pick') && p.textContent.slice(0, 60); });
      }).then(function (t) {
        var back = $('.modal-back');
        if (back) back.parentNode.removeChild(back);
        type($('#auditq'), '');
        return t;
      });
    }),
    step('Audit: a printer Meraki sees but nobody claims; Add as equipment… asks for the serial', function () {
      type($('#auditq'), 'lib-printer');
      return waitFor('unclaimed finding', function () {
        return $$('button[data-fix]').filter(function (b) { return b.textContent === 'Add as equipment…'; })[0];
      }).then(function (btn) {
        btn.click();
        return waitFor('serial and room boxes', function () { return $('#fv-serial') && $('#fv-room'); });
      }).then(function () {
        check($('#fv-room').value, 'the room should start as Meraki\'s description');
        var back = $('.modal-back');
        if (back) back.parentNode.removeChild(back);
        type($('#auditq'), '');
        return 'asks for the serial and the room';
      });
    }),
    step('Audit: a spare that is not a Chromebook but is in PDQ: Remove it from PDQ… explains the manual step; Change role… to a kiosk asks for a room (T46)', function () {
      type($('#auditq'), 'is not a Chromebook');
      return waitFor('the finding', function () { return $$('button[data-fix]').filter(function (b) { return b.textContent === 'Remove it from PDQ…'; })[0]; }).then(function (rm) {
        rm.click();
        return waitFor('instructions', function () { return /PDQ Connect/.test(($('.modal') || {}).textContent || '') && /no longer lists it/.test($('.modal').textContent); });
      }).then(function () {
        $('.modal #no').click();
        var ch = $$('button[data-fix]').filter(function (b) { return b.textContent === 'Change role…'; })[0];
        check(ch, 'no Change role… button');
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
        return 'both choices';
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
    step('Management: Status shows writes and the five copies', function () {
      var tab = $('[data-tab=management]');
      check(tab, 'no Management tab');
      tab.click();
      return waitFor('copies', function () { return $$('[data-copy-run]').length === 5; }).then(function () {
        check(/On\. Every change writes the GAdmin fields right away/.test($('main').textContent), 'writes not on');
      });
    }),
    step('Management: Technicians list', function () {
      $('[data-mgmt=techs]').click();
      return waitFor('techs', function () { return $$('main tbody tr').length >= 6; }).then(function (n) { return n === true ? '' : ''; });
    }),
    step('Management: Import lists the file in the imports folder and previews it', function () {
      $('[data-mgmt=import]').click();
      return waitFor('the file', function () { return $('[data-imp-file]'); }).then(function (b) {
        if (!/new-devices-sample\.csv/.test($('main').textContent)) throw new Error('the folder\'s file is not listed');
        b.click();
        return waitFor('preview', function () { return $('[data-imp-run]') && /5CDFOLDER1/.test($('main').textContent) && /Loaded from new-devices-sample\.csv/.test($('main').textContent); });
      }).then(function (b) { return b.textContent; });
    }),
    step('Management: Import previews a pasted CSV, then imports after 10 s', function () {
      $('[data-mgmt=import]').click();
      return waitFor('import box', function () { return $('#impcsv'); }).then(function (box) {
        box.value = 'Serial,Model,School,Role,Room\n5CDSELF1,Dell 3120,NPS,Spare,\n5CDSELF2,Dell 3120,NPS,Library Loaner,\nFXVM0SD,Dell 3100,NPS,Spare,\n5CDSELF3,Dell 3120,NPS,,\n5CDSELF4,Dell 3120,NPS,Kiosk,';
        $('[data-imp-preview]').click();
        return waitFor('preview', function () { return /5CDSELF3/.test($('main').textContent) && $('[data-imp-run]'); });
      }).then(function (b) {
        check(/Role is required/.test($('main').textContent), 'a blank role should be a problem row');
        check(/Room is required: a kiosk needs one/.test($('main').textContent), 'a kiosk with no room should be a problem row');
        var said = b.textContent;
        b.click();
        return wait(10800).then(function () { return waitFor('imported', function () { return !$('[data-imp-run]') && said; }, 10000); });
      }).then(function (said) { return said + '; ' + toasts(); });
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
        check(said === 'Run on ' + (n - 1) + ' devices', 'the run button says "' + said + '" for ' + n + ' selected, one not in the record');
        check(/1 with a problem/.test($('#bchange').textContent), 'the unknown serial is not a problem');
        b.click();
        return wait(10800).then(function () { return waitFor('done', function () { return selected() === 0 && !$('[data-bulk-run]') && said; }, 10000); });
      }).then(function (said) { return said + '; ' + toasts(); });
    }),
    step('Management: Bulk actions: NPS (over 300 devices) runs in 2 runs; run 2 fails, so the rest stays selected', function () {
      return waitFor('NPS button', function () { return $('[data-sel-key="school:NPS"]'); }).then(function (b) {
        var n = btnCount(b);
        check(n > 300, 'NPS has only ' + n + ' devices');
        b.click();
        return waitFor('NPS selected', function () { return selected() === n && $('[data-sel-key="school:NPS"]').classList.contains('on'); }).then(function () {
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
      });
    }),
    step('Management: Bulk actions: add NPS back and run all of it in 2 runs; the selection clears', function () {
      var n = btnCount($('[data-sel-key="school:NPS"]'));
      $('[data-sel-key="school:NPS"]').click();
      return waitFor('all NPS selected', function () { return selected() === n && $('[data-sel-key="school:NPS"]').classList.contains('on'); }).then(function () {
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
          return /Bulk: Change room to B14 \(run 1 of 2\)/.test(t) && /Bulk: Change room to B14 \(run 2 of 2\)/.test(t) && $$('main tbody tr').length;
        }, 15000);
      }).then(function (n) {
        $('[data-tab=management]').click(); // back, for the Management steps below
        return n + ' rows for "B14"';
      });
    }),
    step('Management: Rollover dry run answers', function () {
      $('[data-mgmt=rollover]').click();
      return waitFor('dry run', function () { return $('[data-roll-preview]'); }).then(function (b) {
        b.click();
        return waitFor('result', function () { var m = /(\d+) devices? to roll over/.exec($('main').textContent); return m && m[0]; });
      });
    }),
    step('Management: Audit flags lists the 56 checks', function () {
      $('[data-mgmt=flags]').click();
      return waitFor('flags', function () { return $$('[data-flag-on]').length === 56; });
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
      var label = 'Spare that is not a Chromebook is still in PDQ';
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
        check($('#lt-years').value === '10', 'the default is ' + $('#lt-years').value + ' years');
        $('#lt-years').value = '100'; // nothing is that old
        $('[data-lt-preview]').click();
        return waitFor('nothing to remove', function () { var m = $('.modal'); return m && /Nothing to remove/.test(m.textContent) && m.querySelector('#no'); });
      }).then(function (no) {
        no.click();
        $('#lt-years').value = '10';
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
        return waitFor('saved', function () { return /rows saved as gansett-devices-ai-safe-[\d-]+\.csv in tech-inventory-exports/.test(toasts()) && toasts(); });
      });
    }),
    step('Management: Exports confirms who gains full files, then saves', function () {
      $('[data-mgmt=exports]').click();
      return waitFor('exports', function () { return $('[data-exports-save]') && $('[data-hashkey]'); }).then(function () {
        $('input[name=fx][value=technicians]').click();
        $('[data-exports-save]').click();
        return waitFor('confirm', function () { var m = $('.modal'); return m && /technicians? who (is|are) not an admin gains?/.test(m.textContent) && m.querySelector('#yes'); });
      }).then(function (yes) {
        yes.click();
        return waitFor('saved', function () { var r = $('input[name=fx][value=technicians]'); return /Saved/.test(toasts()) && r && r.checked; });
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
    })
  ];

  // ?selftest=shot-<name>: no checks, just puts the page in one state and stops there, for a
  // screenshot (see app/README.md). Names: bulk, search, filtered, audit, log, import, status, exports, archive, device,
  // omnibox (device and omnibox also need ?q=<serial>).
  var shot = (/[?&]selftest=shot-([a-z]+)/.exec(location.search) || [])[1];
  function chooseSchool(v) { var sel = $('#school'); if (sel && sel.value !== v) { sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); } }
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
  var SHOTS = {
    bulk: function () {
      return openManagement('bulk').then(function () {
        return waitFor('buttons', function () { return $('[data-sel-key="role:NPS:spare"]'); });
      }).then(function () {
        $('[data-sel-key="role:NPS:spare"]').click();
        return waitFor('spares', function () { return $('[data-sel-key="role:NPS:spare"]').classList.contains('on') && selected() > 0; });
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
    // Search with the Audit's marks on several rows: the class cart --showcase puts in Room 204.
    searchflags: function () {
      return waitFor('rows', function () { return $$('#results tbody tr').length; }).then(function () {
        chooseSchool('NPS');
        return waitFor('NPS rows', function () { return $$('#results tbody tr').length > 50; });
      }).then(function () {
        return waitFor('marks', function () { return $('#results .lvl.mk'); }, 20000);
      }).then(function () {
        type($('#q'), 'room 204');
        return waitFor('the cart', function () { var n = $$('#results tbody tr').length; return n > 5 && n < 20; });
      });
    },
    audit: function () {
      // The grey detail line under a finding is cut with "…" at 640 px, which makes the table about 1640 px
      // wide; a shorter cut (the page's own behaviour, full text on hover) brings it to about 1300 px.
      var st = document.createElement('style'); st.textContent = '.facts { max-width: 280px; }'; document.head.appendChild(st);
      $('[data-tab=audit]').click();
      return waitFor('findings', function () { return $$('[data-fix]').length; }).then(function () { chooseSchool('NPS'); return waitFor('NPS findings', function () { return $$('[data-fix]').length; }); }).then(function () {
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
        return waitFor('file list', function () { return $('[data-imp-file]'); });
      }).then(function (b) {
        b.click();
        return waitFor('import preview', function () { return $('[data-imp-run]'); });
      });
    },
    status: function () {
      return openManagement('status').then(function () { return waitFor('status', function () { return $('#logsize'); }); }).then(function () { dropCards(['Services']); });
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
    // ?selftest=shot-mgmt&sub=<status|techs|...>: any Management page as it first opens.
    mgmt: function () {
      var sub = (/[?&]sub=([a-z]+)/.exec(location.search) || [])[1] || 'status';
      return openManagement(sub).then(function () { return waitFor(sub + ' loaded', function () { return !$('main .shimmer'); }, 20000); });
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
    (shot ? shotSteps : steps).reduce(function (p, s) { return p.then(s); }, wait(300)).then(function () {
      if (shot) return;
      var pre = document.createElement('pre');
      pre.id = 'selftest';
      pre.textContent = 'SELFTEST\n' + out.join('\n') + '\nPAGE ERRORS: ' + (errors.join(' | ') || 'none') + '\nSELFTEST END';
      document.body.appendChild(pre);
    });
  });
})();
