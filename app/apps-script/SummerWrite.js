// The summer wizard's two write steps (T71, ADR-0005 rule 64), enabled once the quiet window has ended.
//
//   advanceGrades   the grade in the annotated user and location of every assigned student device whose
//                   Google Admin text differs from the record's only in the grade ("(5)" -> "(6)", "NPS (5th)" ->
//                   "NPS (6th)"). Google Admin only: the record keeps the grade on the person, so it does not change.
//   leavingSpares   the devices of the leaving classes become Spares at the school they were at, in that school's
//                   Spare OU (when it has one), no person, the annotated user "Spare from Class of 20XX" (a District
//                   setting; blank writes nothing). The leaving classes are the graduates (classes up to last June,
//                   people who have left the user list included) and a class that has left a school: the
//                   students' own OU is at another school than their devices, for at least half of the class's
//                   devices (one student who moved alone is a stray device, not a class).
//
// Each step shows its full list as a preview (Rollover.state carries the rows); an admin clicks Run; a run is one
// transaction with one Undo (parts of Bulk.MAX devices, Bulk.GADMIN_MAX for the Google Admin only step), with a copy
// of the master record before the first part and after the last (Archive.around, as a bulk action has). The tool still
// creates no OU and deactivates no account (rule 47): it reads devices, patches annotated text and moves devices.
//
// Each school has its own run (T82, ADR-0005 rule 86): the page shows one school's list and Run does that school's devices only,
// each run its own transaction (and so its own Undo). A graduate's device becomes a spare at the school it was at.
//
// The lists are worked out from plain data (lists): no clock, no outside system.

var SummerWrite = {
  /** @return {number} devices in one part of a run */
  partSize: function (stepId) { return stepId === 'advanceGrades' ? Bulk.GADMIN_MAX : Bulk.MAX; },

  /** @param {number|string} classYear @return {string} the annotated user of a spare handed back by that class */
  spareText: function (classYear) { return Core.spareText(District.get().values.spareText, classYear); },

  /**
   * Both lists.
   * @param {{end: number, people: Object[], devices: Object[], annotated: Object<string, Object>, former: Object[], left: Object<string, boolean>, spareText: string}} d
   *   the data of Rollover.checks, with `annotated` (GAdmin_Copy rows by serial) and `spareText` (the District's text)
   * @return {{advance: Object[], leaving: Object[]}}
   */
  lists: function (d) {
    var E = d.end, schools = Core.getSchools(), left = d.left || {}, annotated = d.annotated || {};
    var byEmail = {}, formerBy = {};
    d.people.forEach(function (p) { byEmail[p.email] = p; });
    (d.former || []).forEach(function (f) { formerBy[f.email] = f; });
    var nameOf = function (p) { return (p.firstName + ' ' + p.lastName).trim(); };
    var assigned = d.devices.filter(function (v) { return v.role === 'assigned' && v.person; });

    // A class that has left a school: its students' OU is at another school than the device, for at least half of the
    // class's devices. Counted per class year first.
    var perYear = {}, moved = {};
    assigned.forEach(function (v) {
      var p = byEmail[v.person];
      if (!p || p.role !== 'student' || p.transition === 'yes' || Core.hasLeft(p)) return;
      var y = Rollover.classYearOf_(p);
      if (y < E) return;
      perYear[y] = (perYear[y] || 0) + 1;
      var place = Core.studentPlace(Actions.person(p), schools);
      if (place.kind === 'class' && v.school && place.school !== v.school) { var k = y + ' ' + v.school + ' ' + place.school; moved[k] = (moved[k] || 0) + 1; }
    });

    // m7: a class already part-way through the step stays a class. The spares this step made (their annotated user is the District's spare text for
    // the class year) count as members of their class, at the school they were at, so handing students new devices at the new school halfway
    // through does not shrink the class below half and turn the rest into strays. With the spare text blank, nothing is counted (as before).
    var madeAt = {}, madeIn = {};
    var tpl = String(d.spareText || '').trim();
    if (tpl && tpl.indexOf(Core.CLASS_YEAR_TOKEN) >= 0) {
      var re = new RegExp('^' + tpl.split(Core.CLASS_YEAR_TOKEN).map(function (x) { return x.replace(/\s+/g, ' ').replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&'); }).join('(\\d{4})') + '$');
      d.devices.forEach(function (v) {
        var c = annotated[v.serial], m = v.role === 'spare' && v.school && c ? re.exec(String(c.annotatedUser || '').replace(/\s+/g, ' ').trim()) : null;
        if (!m || Number(m[1]) < E) return;
        madeAt[m[1] + ' ' + v.school] = (madeAt[m[1] + ' ' + v.school] || 0) + 1;
        madeIn[m[1]] = (madeIn[m[1]] || 0) + 1;
      });
    }

    var row = function (v, who, year, why, isLeft) {
      var r = { serial: v.serial, person: v.person, name: nameOf(who), school: v.school, classYear: year, why: why, left: !!isLeft, annotatedUser: Core.spareText(d.spareText, year), ou: '' };
      if (!v.school) r.problem = 'No school in the record: set it first, since a spare belongs to a school (Audit lists it as an incomplete record).';
      else if (!annotated[v.serial]) r.ou = 'Not in Google Admin: only the record changes';
      else {
        var ou = Core.roleOuFor(v.school, 'spare', schools);
        r.ou = ou || 'OU not moved: no spare OU set for ' + v.school;
      }
      return r;
    };
    var leaving = [];
    assigned.forEach(function (v) {
      var p = byEmail[v.person], f = !p && formerBy[v.person], who = p || f;
      if (!who || who.role !== 'student' || left[who.email] || (p && p.transition === 'yes')) return;
      var y = Rollover.classYearOf_(who);
      if (y > 0 && y <= E - 1) {
        leaving.push(row(v, who, y, 'The class of ' + y + ' has graduated' + (f ? ' and ' + nameOf(f) + ' has left the user list' : ''), !!f));
        return;
      }
      if (!p || Core.hasLeft(p) || y < 1) return;
      var place = Core.studentPlace(Actions.person(p), schools);
      if (place.kind !== 'class' || !v.school || place.school === v.school) return;
      var key = y + ' ' + v.school + ' ' + place.school;
      if ((moved[key] + (madeAt[y + ' ' + v.school] || 0)) * 2 >= perYear[y] + (madeIn[y] || 0)) leaving.push(row(v, p, y, 'The class of ' + y + ' has left ' + v.school + ' for ' + place.school, false));
    });
    var order = function (a, b) { return a.classYear - b.classYear || (a.school < b.school ? -1 : a.school > b.school ? 1 : 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.serial < b.serial ? -1 : 1); };
    leaving.sort(order);

    // Advance grades: the grade is the only difference. A device in the other list is not advanced.
    var inLeaving = {};
    leaving.forEach(function (r) { inLeaving[r.serial] = true; });
    var advance = [];
    assigned.forEach(function (v) {
      var p = byEmail[v.person], c = annotated[v.serial];
      if (inLeaving[v.serial] || !p || p.role !== 'student' || Core.hasLeft(p) || !c || String(c.status || '').toUpperCase() === 'DEPROVISIONED') return;
      var person = Actions.person(p);
      var wantU = Core.annotatedUser(person), wantL = Core.annotatedLocation(v, person);
      var u = Core.gradeOnlyDiff(c.annotatedUser, wantU), l = Core.gradeOnlyDiff(c.annotatedLocation, wantL);
      if (!u && !l) return;
      var arow = {
        serial: v.serial, person: v.person, name: nameOf(p), school: v.school, classYear: Rollover.classYearOf_(p),
        from: { annotatedUser: String(c.annotatedUser || ''), annotatedLocation: String(c.annotatedLocation || '') },
        to: { annotatedUser: u ? wantU : String(c.annotatedUser || ''), annotatedLocation: l ? wantL : String(c.annotatedLocation || '') }
      };
      if (!v.school) arow.problem = 'No school in the record: set it first, since each school runs its own rollover (Audit lists it as an incomplete record).';
      advance.push(arow);
    });
    advance.sort(order);
    return { advance: advance, leaving: leaving };
  },

  /**
   * The two steps of Rollover.checks, as the same kind of object the other four are.
   * @param {Object} d the data of Rollover.checks @param {function(number, string, string=): string} plural
   * @param {function(string[]): string} common
   * @param {string=} only a school code: that school's two steps (T82); omitted, the whole district's
   * @return {Object[]} [advanceGrades, leavingSpares]
   */
  checks_: function (d, plural, common, only) {
    var lists = SummerWrite.listsOf_(d, only);
    var years = function (rows) { var y = {}; rows.forEach(function (r) { y[r.classYear] = (y[r.classYear] || 0) + 1; }); return y; };
    var base = function (i, o) { return Object.assign({ id: Rollover.STEPS[i].id, title: Rollover.STEPS[i].title, write: true, ok: false, unclear: false, school: '', rows: [], counts: {} }, o); };

    var adv = lists.advance, ay = years(adv);
    var advance = base(2, {
      ok: !adv.length, school: common(adv.map(function (r) { return r.school; })), rows: adv,
      counts: { devices: adv.length, classes: Object.keys(ay).length },
      expects: adv.length ? ['Rewrite the grade in the annotated user and location of ' + plural(adv.length, 'device') + ' in Google Admin (' +
        Object.keys(ay).sort().map(function (y) { return 'class of ' + y + ': ' + ay[y]; }).join(', ') + '). Run it here: only the grade changes.']
        : ['Every assigned student device carries its student’s grade in Google Admin.']
    });

    var lv = lists.leaving, ly = years(lv), problems = lv.filter(function (r) { return r.problem; });
    var lines = [];
    Object.keys(ly).sort().forEach(function (y) {
      var of = lv.filter(function (r) { return String(r.classYear) === y; });
      var why = of[0].why.replace(/ and .* has left the user list$/, '');
      lines.push(plural(of.length, 'device') + ' of the class of ' + y + ' become spares at the school ' + (of.length === 1 ? 'it was' : 'they were') + ' at (' + why.charAt(0).toLowerCase() + why.slice(1) + ').');
    });
    if (lv.length) lines.push('Run it here: each becomes a Spare with no user, in its school’s spare OU.');
    if (problems.length) lines.push(plural(problems.length, 'device') + ' cannot be run: no school in the record (set it first).');
    var leaving = base(3, {
      ok: !lv.length, school: common(lv.map(function (r) { return r.school; })), rows: lv,
      counts: { devices: lv.length, classes: Object.keys(ly).length, left: lv.filter(function (r) { return r.left; }).length, problems: problems.length },
      expects: lines.length ? lines : ['No device is assigned to a class that has left' + (only ? ' ' + only : '') + '.'],
      rule: Rollover.LEAVING_RULE // the rule is written on the step (T82, rule 86)
    });
    return [advance, leaving];
  },

  /**
   * One school's part of the lists (T82): the rows of the devices at that school (the school a graduate's device was at). A device
   * with no school in the record is in no school's list; Rollover.state names those apart.
   * @param {Object} d the data of Rollover.checks (the lists are kept on it, so each school does not work them out again)
   * @param {string=} school omitted: every row
   * @return {{advance: Object[], leaving: Object[]}}
   */
  listsOf_: function (d, school) {
    var all = d.lists_ || (d.lists_ = SummerWrite.lists(d));
    if (!school) return all;
    var mine = function (r) { return r.school === school; };
    return { advance: all.advance.filter(mine), leaving: all.leaving.filter(mine) };
  },

  // --- the lists, afresh from the record -----------------------------------------------------------------

  /** @return {{advance: Object[], leaving: Object[]}} the lists from the master record and the nightly Google Admin copy now */
  fresh_: function () {
    var sm = Rollover.summerOf(Rollover.today_(), District.get().values);
    return SummerWrite.lists(Rollover.data_(sm.end, null, Store.read('People'), Store.read('Devices'), Store.read('GAdmin_Copy'), Store.read('Audit_Hidden'), Rollover.today_(),
      Store.read('Former_People'), District.get().values.spareText));
  },

  /**
   * The devices Audit leaves to a step: once summer has ended and a school's list holds N or more devices (the batchSchool
   * flag), those devices' own "behind", "assigned to a suspended account", wrong OU and other-school findings give way to the step's
   * one finding. A list below N, or a stray device, keeps its own findings. A step an admin skipped this year (Skip this year, rule 86)
   * hides the per-device findings of every device on that school's list, whatever its length; a stray device not on the list keeps its own.
   * Only the schools that hold classes have a step, so a device at any other school is on no list (Rollover.checksBySchool_ names it apart).
   * @param {string} today YYYY-MM-DD @param {Object} values District values
   * @param {Object[]} people @param {Object[]} devices @param {Object[]} gcopy @param {Object[]} hidden @param {Object[]} former
   * @param {number} n the batch size; Infinity turns it off
   * @param {Object<string, Object<string, boolean>>=} skipped the steps skipped this school year, by school: { NHS: { leavingSpares: true } }
   * @return {{advance: Object<string, boolean>, leaving: Object<string, boolean>}} serials
   */
  sets: function (today, values, people, devices, gcopy, hidden, former, n, skipped) {
    var out = { advance: {}, leaving: {} };
    var sm = Rollover.summerOf(today, values);
    skipped = skipped || {};
    var anySkip = Object.keys(skipped).length > 0;
    if (!((isFinite(n) && n >= 1) || anySkip)) return out; // m5: from the day the summer opens, not only once it has ended: July's hundreds of single 'behind' findings are one step finding
    var l = SummerWrite.lists(Rollover.data_(sm.end, null, people, devices, gcopy, hidden, today, former, values.spareText));
    var holders = Rollover.stepSchools_(l);
    // Each school's step is its own finding (rule 86), so each school's list decides on its own whether it is long enough.
    ['advance', 'leaving'].forEach(function (k) {
      var by = {};
      l[k].forEach(function (r) { if (holders.indexOf(r.school) >= 0) (by[r.school] = by[r.school] || []).push(r); });
      Object.keys(by).forEach(function (code) {
        var skip = skipped[code] || {};
        var long = by[code].length >= n;
        by[code].forEach(function (r) {
          // Skip on "Advance grades" hides that list; Skip on "Devices of the leaving classes become spares" hides that list; Skip on "Graduated class
          // is cleared" hides the graduates on it (the devices still assigned to a class that has graduated).
          var skippedHere = k === 'advance' ? skip.advanceGrades : skip.leavingSpares || (skip.graduatedClass && Number(r.classYear) <= sm.end - 1);
          if (long || skippedHere) out[k][r.serial] = true;
        });
      });
    });
    return out;
  },

  // --- Run ------------------------------------------------------------------------------------------------

  /**
   * Run one write step, or one part of it: the first Bulk.MAX (or GADMIN_MAX) devices still on the list, in one
   * transaction. The list is worked out again at the moment of the run, so a part never writes what the record or
   * Google Admin no longer wants.
   * @param {{email: string}} tech
   * @param {string} stepId 'advanceGrades' or 'leavingSpares'
   * @param {{school: string, part: number, of: number}=} opts school: the school this run is for (required, rule 86); this run is part n of m of one list
   * @return {{ok: boolean, txId: ?string, message: string, done: number, left: number, copies: Object[]}}
   */
  run: function (tech, stepId, opts) {
    var meta = Rollover.STEPS.filter(function (s) { return s.id === String(stepId); })[0];
    if (!meta || !meta.write) throw Debug.userError('The tool runs only two steps of the summer checklist: Advance grades, and Devices of the leaving classes become spares. That one is not a step the tool runs.');
    var school = Rollover.schoolOf_(opts && opts.school, false); // each school runs its own (T82, rule 86)
    var sm = Rollover.summerOf(Rollover.today_(), District.get().values);
    if (!sm.ended) throw Debug.userError('Summer’s quiet window ends on ' + sm.to + '. The two summer steps that write can be run after it.');
    var of = Number(opts && opts.of), part = Number(opts && opts.part);
    var series = Number.isInteger(of) && Number.isInteger(part) && of > 1 && of <= 1000 && part >= 1 && part <= of;
    var base = 'Summer: ' + meta.title + ', ' + school; // the school is in the Log's action, so each school's run has its own Undo
    var label = base + (series ? ' (run ' + part + ' of ' + of + ')' : '');
    var size = SummerWrite.partSize(meta.id);
    // A device that already waits for Google Admin (writes are off) is not taken again: the catch-up writes the record's grade on it,
    // so each part of an Advance grades run with writes off queues the next devices, not the same first ones.
    var listOf = function () {
      var waits = {};
      if (meta.id === 'advanceGrades') Store.read('Waiting').forEach(function (w) { waits[w.serial] = true; });
      return SummerWrite.fresh_()[meta.id === 'advanceGrades' ? 'advance' : 'leaving'].filter(function (r) { return r.school === school && !r.problem && !waits[r.serial]; });
    };
    // A copy of the whole master record before and/or after, as Management → Archive says (T42).
    var res = Archive.around(tech, base, function () { return listOf().length > 0; }, function () {
      return meta.id === 'leavingSpares' ? SummerWrite.runSpares_(tech, label, listOf().slice(0, size)) : SummerWrite.runAdvance_(tech, label, listOf().slice(0, size));
    }, series ? { before: part === 1, after: part === of } : null);
    if (res && res.ok !== false) res.left = listOf().length;
    return res;
  },

  runSpares_: function (tech, label, rows) {
    var res = Actions.run(tech, label, null, function (ctx) {
      var changes = [];
      rows.forEach(function (r) {
        var d = ctx.bySerial[r.serial];
        if (!d || d.role !== 'assigned' || d.person !== r.person) return;
        var after = Actions.copy(d);
        after.person = '';
        after.role = 'spare';
        changes.push({ before: d, after: after, spareFrom: r.classYear });
      });
      if (!changes.length) return { ok: false, message: 'Nothing to change: no device of a leaving class is assigned.' };
      return changes;
    });
    if (res && res.ok !== false) res.done = (res.devices || []).length;
    return res;
  },

  runAdvance_: function (tech, label, rows) {
    if (!rows.length) return { ok: false, message: 'Nothing to write: every grade in Google Admin is current.' };
    var byEmail = Views.byKey(Store.read('People'), 'email'), bySerial = Views.byKey(Store.read('Devices'), 'serial');
    var tx = Store.tx(tech.email, label);
    // One path: every device's grade write is queued (from the nightly copy, grade-only: the rows say `g`, so the drain writes the grade and
    // nothing else for a device these are the only rows of), committed in one save, and a run of the District's size or less is written at once.
    var inline = !GAdminQueue.isBig(rows.length) && Actions.writesOn();
    var q = Store.withLock(function () {
      var r = GAdminQueue.queueAdvance(tx, rows, byEmail, bySerial, { inline: inline });
      if (r.queued) Store.commit(tx);
      return r;
    });
    var results = Actions.afterQueue_(tx, null, { people: {} }, q, inline);
    var did = results.filter(function (x) { return x.gadmin !== 'same' && x.gadmin !== 'none'; });
    if (!did.length) return { ok: true, txId: null, devices: results, done: 0, message: 'Google Admin already carries the current grades.' };
    var rep = Actions.report(tx, did, { googleOnly: true });
    rep.done = did.length;
    return rep;
  },

  // --- a run in parts is several transactions (m8) ------------------------------------------------------------

  /**
   * The parts of the run this transaction belongs to. A run over more devices than one part holds is committed part by part, each part its own
   * transaction named "(run n of m)" with its own Undo; this finds the others so the Undo can offer to take the whole run back.
   * @param {{action: string, txId: string}} first the first Log row of the transaction
   * @return {?{part: number, of: number, count: number, txIds: string[]}} null when it is not one part of a run in parts; txIds are every part's, by part (a part not found is left out)
   */
  seriesOf_: function (first) {
    var m = /^(Summer: .+) \(run (\d+) of (\d+)\)$/.exec(String(first.action || ''));
    if (!m) return null;
    var base = m[1], of = Number(m[3]), mine = Number(m[2]), parts = [];
    Store.findLogRows(['action', 'txId'], function (o) {
      var x = o.action.indexOf(base + ' (run ') === 0 ? /^ \(run (\d+) of (\d+)\)$/.exec(o.action.slice(base.length)) : null;
      if (x && Number(x[2]) === of && (!parts.length || parts[parts.length - 1].txId !== o.txId)) parts.push({ part: Number(x[1]), txId: o.txId });
      return false;
    });
    // The series the transaction is in: parts run 1, 2, ... in order, and a series run again later starts over at 1.
    var series = [], at = -1;
    parts.forEach(function (x) { if (x.part === 1 || !series.length) series.push([]); series[series.length - 1].push(x); if (x.txId === first.txId) at = series.length - 1; });
    var mineSeries = at >= 0 ? series[at] : [];
    var seen = {}, ids = mineSeries.filter(function (x) { if (seen[x.part]) return false; seen[x.part] = true; return true; }).sort(function (a, b) { return a.part - b.part; });
    return { part: mine, of: of, count: ids.length, txIds: ids.map(function (x) { return x.txId; }) };
  },

  // --- Undo of the Google Admin only step ----------------------------------------------------------------------

  /** @param {string} action a Log action @return {boolean} */
  isAdvance_: function (action) { return /Summer: Advance grades/.test(String(action || '')); },

  /** The device texts an Advance grades transaction wrote: Log rows that reached Google Admin. */
  wrote_: function (txId, onlySerial) {
    var rows = Store.readLogRows(Store.logRowsOf('txId', [txId])), last = {};
    rows.forEach(function (r) {
      // 'unknown': no answer came, the text may have landed. undoScan_ reads each device live, so one that did not land is left alone.
      if (r.system === 'GAdmin' && (r.result === 'done' || r.result === 'unknown') && (r.field === 'annotatedUser' || r.field === 'annotatedLocation') && (!onlySerial || r.serial === onlySerial)) last[r.serial + ' ' + r.field] = r;
    });
    return Object.keys(last).map(function (k) { return last[k]; }); // one row a field: a write tried again has a row for each try
  },

  /**
   * Reads the record and Google Admin for an Undo of an Advance grades run, device by device (ADR-0005 rules 8, 17, 54). The old
   * text goes back only where Google Admin still holds what the run wrote and the device still belongs to the same user.
   *   deleted  deleted since, and Google Admin still shows it ACTIVE with the run's text (its blank was refused): writing a user
   *            onto a deleted device would break rule 8, so the whole Undo is refused (`refused`)
   *   person   its user is someone else now: left alone, as a field changed since
   *   unread   Google Admin did not answer: not checked (never counted as "changed since")
   *   back     serial -> the Log rows whose old text goes back
   * A device deleted since whose Google text was blanked or deprovisioned has nothing to undo and is left alone quietly.
   * @param {string} txId @param {string=} onlySerial
   * @return {{total: number, order: string[], by: Object, refused: Array, person: string[], unread: string[], back: Object, backFields: number}}
   */
  undoScan_: function (txId, onlySerial) {
    var g = Services.gadmin();
    var wrote = SummerWrite.wrote_(txId, onlySerial);
    var devices = Views.byKey(Store.read('Devices'), 'serial');
    var by = {}, order = [];
    wrote.forEach(function (r) { if (!by[r.serial]) { by[r.serial] = []; order.push(r.serial); } by[r.serial].push(r); });
    var scan = { total: wrote.length, order: order, by: by, refused: [], person: [], unread: [], back: {}, ids: {}, backFields: 0 };
    order.forEach(function (serial) {
      var rows = by[serial], d = devices[serial];
      if (d && d.person !== rows[0].person) { scan.person.push(serial); return; }
      var live;
      try { live = g.getDevice(serial); } catch (e) { scan.unread.push(serial); return; }
      if (!live || String(live.status).toUpperCase() === 'DEPROVISIONED') return;
      var back = rows.filter(function (r) { return (live[r.field] || '') === r['new']; });
      if (!back.length) return;
      if (!d) {
        scan.refused.push({ serial: serial, field: '', why: 'deleted', text: serial + ' was deleted after this run, but Google Admin still shows it active with the grade the run wrote (its blank did not take), and nothing may write a user onto a deleted device. Fix first: use Retry Google Admin for ' + serial + ' on its page so the blank takes, then undo again.' });
        return;
      }
      scan.back[serial] = back;
      scan.ids[serial] = live.deviceId; // the id from the read, so the write needs no second lookup
      scan.backFields += back.length;
    });
    return scan;
  },

  /**
   * What an Undo of an Advance grades run would do, in Actions.undoPreview's shape: no record change, the old text back on
   * each device whose Google Admin text is still what the run wrote and whose user is the same. `refused` lists what stops the
   * whole Undo, `blocked` is a plain message when it cannot start (a drain has a write of the run in flight).
   */
  undoPreview: function (txId, first, onlySerial, blocked) {
    var writesOn = Actions.writesOn(), stop = blocked; // with writes off or waiting for approval the Undo queues like every write; only a drain with the write in flight stops it
    var scan = stop ? { total: SummerWrite.wrote_(txId, onlySerial).length, order: [], refused: [], person: [], unread: [], back: {}, backFields: 0 } : SummerWrite.undoScan_(txId, onlySerial);
    return {
      txId: first.txId, action: first.action, when: first.when, tech: first.tech,
      devices: [], knockOns: [], gadminOnly: true, writesOn: writesOn, waitWhy: GAdminQueue.waitReason(), refused: scan.refused, blocked: stop,
      gadmin: { total: scan.total, back: scan.backFields, devices: Object.keys(scan.back).length, skip: { person: scan.person.length, unread: scan.unread.length } }
    };
  },

  /**
   * Undo of an Advance grades run: the old text goes back where Google Admin still holds what the run wrote and the user is the same. It takes the one
   * path of every Google Admin write: grades that still wait leave the queue, the others are queued (with the old text itself, GAdminQueue.queueUndoAdvance)
   * in one commit with their Log rows, and written at once when writes are on and need no approval, else they wait (writes off, an admin's approval) and the
   * answer says so. null for any other transaction.
   */
  undo: function (tech, txId, first, onlySerial) {
    if (!SummerWrite.isAdvance_(first.action)) return null;
    var label = 'Undo ' + String(first.action).replace(/^Undo /, '');
    var scan = SummerWrite.undoScan_(txId, onlySerial);
    if (scan.refused.length) return { ok: false, refused: scan.refused, message: Actions.undoRefusalMessage_(scan.refused, scan.order.length) };
    var tx = Store.tx(tech.email, label);
    var items = Object.keys(scan.back).map(function (serial) {
      return { serial: serial, person: scan.by[serial][0].person, deviceId: scan.ids[serial],
        rows: scan.back[serial].map(function (r) { return { field: r.field, old: r['new'], 'new': r.old }; }) };
    });
    var inline = !GAdminQueue.isBig(items.length) && Actions.writesOn();
    var done = Store.withLock(function () {
      // Grades that still wait in the queue leave it (the Undo of a write that never went out), in the same save as the new rows.
      var n = Actions.dropWaiting_(tx, { txId: txId, only: onlySerial }, null);
      var r = GAdminQueue.queueUndoAdvance(tx, items);
      scan.unread.forEach(function (serial) { tx.log({ serial: serial, person: scan.by[serial][0].person, system: 'GAdmin', field: 'read', old: '', 'new': '', result: 'unknown' }); }); // not checked: a Log row of its own
      if (n || r.queued || scan.unread.length) Store.commit(tx);
      return { dropped: n, q: r };
    });
    var dropped = done.dropped, q = done.q;
    var droppedText = dropped ? ' ' + (dropped === 1 ? 'The grade of one device still waited: it was taken out of the queue.' : 'The grades of ' + dropped + ' devices still waited: they were taken out of the queue.') : '';
    var plural = function (n) { return n + (n === 1 ? ' device' : ' devices'); };
    var left = scan.person.length ? ' ' + plural(scan.person.length) + (scan.person.length === 1 ? ' was' : ' were') + ' left alone: the user is someone else now.' : '';
    var unread = scan.unread.length ? ' Google Admin did not answer for ' + plural(scan.unread.length) + ', so ' + (scan.unread.length === 1 ? 'it was' : 'they were') + ' not checked' : '';
    if (!q.queued) {
      if (dropped) return { ok: true, txId: tx.id, devices: [], message: 'Undone.' + droppedText + left };
      if (unread) return { ok: false, message: 'Nothing was undone.' + unread + ': try again in a few minutes.' + left };
      return { ok: false, message: 'Nothing to undo: every field has changed since.' + left };
    }
    var results = Actions.afterQueue_(tx, null, { people: {} }, q, inline);
    var rep = Actions.report(tx, results, { googleOnly: true });
    rep.message += droppedText + left + (unread ? unread + ': undo again in a few minutes to finish.' : '');
    return rep;
  }
};
