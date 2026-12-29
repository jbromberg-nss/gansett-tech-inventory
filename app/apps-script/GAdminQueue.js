// GAdminQueue: the Waiting queue for Google Admin writes (T75, T79; ADR-0005 rules 71, 72 and 90).
//
// A change to many devices (more than the District setting "Big change from", default 25) saves the record and its Log at once and
// puts each device's Google Admin write in the Waiting tab, in the same commit: no Google call is made while the technician waits.
// A timed job (Jobs.js, "gadmin-drain") then drains the queue in the background:
//   - the device ID and the values Google Admin holds come from the nightly GAdmin copy, so no write is preceded by a search
//     (a device the copy lacks, or whose ID Google no longer knows, is looked up once);
//   - patches go out through patchDevices (UrlFetchApp.fetchAll in chunks), moves to an OU 50 devices a call, deprovisions 50 a call;
//   - what is written is what the RECORD says when the drain runs, never what was queued (review M1: an older write landing last
//     must not undo a newer one). The queued values are what the technician and Management → Status see, and the Log's "waiting" rows;
//   - only the Google fields the queued changes feed are written (D9, 2026-12-28; Plan.googleFieldsFor): each Waiting row remembers its
//     fields (`gf`), and a device with several rows gets the union, each value worked out from the record at the moment of writing.
//
// A small change writes its own devices at once, in the same call (Actions.afterQueue_ -> drainNow), unless writes are off, approval is
// needed, or the device already has a row waiting for an admin's approval (rule 71): then it waits here, behind that row.
//
// Waiting rows: Serial, Since, Tx_Id, Tech, Fields (JSON), Device_Id, Approval, Error, Tries, Last_Try (Schema.js). Approval 'wait'
// means an admin has to approve the row first (rule 71) and it stays that way even after the first week ends; 'yes' is approved.
// A row that fails stays, with its error, and is tried again by "Write them now…", by the next timed run after a switch-on or an
// approval, and by the nightly run.

var GAdminQueue = {
  JOB: 'gadmin-drain',
  CHUNK_DEVICES: 100,           // devices one chunk of the drain takes
  PARK_TRIES: 3,                // a device whose every Waiting row has failed this many times is parked: only a Retry tries it again
  BUSY_PAUSES: 30,              // a drain that meets a busy lock this many times in a row (about 5 minutes) gives up for the night
  APPROVAL_DAYS: 7,             // approval is needed for this many days after the first live run
  BUSY_MS: 4 * 60 * 1000,       // a drain claimed this long ago and not released was killed
  CATCH_UP_MS: 4 * 60 * 1000,   // "Write them now…" stops starting chunks after this
  SWEEP_MS: 2 * 60 * 1000,      // the heartbeat starts the drain for a row nobody has worked on for this long
  LIST_MAX: 200,                // devices the approve screen lists
  SYSTEM: { email: 'the tool' }, // who the tool names when it acts by itself

  // --- District settings ---------------------------------------------------------------------------------------------

  values_: function () { return District.get().values; },

  /** @return {number} a change to more devices than this goes through the drain */
  bigRun: function () { var n = Number(GAdminQueue.values_().bigRun); return n >= 1 ? n : 25; },

  /** @return {number} how many failed writes in a row switch Google Admin writes off */
  failStop: function () { var n = Number(GAdminQueue.values_().failStop); return n >= 1 ? n : 5; },

  /** @return {string[]} the alert addresses: district addresses only, at most two (rule 72) */
  alertTo: function () {
    return String(GAdminQueue.values_().alertEmails || '').toLowerCase().split(/[\s,;]+/).filter(function (a) {
      return /^[a-z0-9._%+-]+@[a-z0-9.-]+$/.test(a) && a.split('@')[1] === Core.DOMAIN;
    }).slice(0, 2);
  },

  /**
   * Whether a write to Google Admin needs an admin's approval today (rule 71): the setting says yes, and the first week after the first
   * live run is not over. Blank first-live-run day: no live run has been approved yet, so approval is needed; the first approval fills it in.
   * @return {{needed: boolean, until: string, from: string}} until is the last day approval is needed ('' while no live run is dated)
   */
  approval: function () {
    var v = GAdminQueue.values_();
    if (v.needApproval !== 'yes') return { needed: false, until: '', from: v.liveFrom || '' };
    if (!v.liveFrom) return { needed: true, until: '', from: '' };
    var until = addDays_(v.liveFrom, GAdminQueue.APPROVAL_DAYS);
    return { needed: today_() <= until, until: until, from: v.liveFrom };
  },

  /** @return {string} '' when a queued write may be written, 'off' (the switch), or 'approval' */
  waitReason: function () {
    if (!Actions.switchOn()) return 'off';
    return GAdminQueue.approval().needed ? 'approval' : '';
  },

  isBig: function (n) { return n > GAdminQueue.bigRun(); },

  // --- queueing (no Google call) ---------------------------------------------------------------------------------------

  copyBySerial_: function () {
    var by = {};
    Store.read('GAdmin_Copy').forEach(function (c) { if (!by[c.serial]) by[c.serial] = c; });
    return by;
  },

  // GAdmin field -> the GAdmin_Copy column that holds it
  FIELDS_: [['annotatedUser', 'annotatedUser'], ['annotatedLocation', 'annotatedLocation'], ['annotatedAssetId', 'assetId'], ['notes', 'notes']],

  /**
   * What the record would have Google Admin hold for one changed device, against what the nightly copy shows. Pure.
   * @param {Object} c the change ({before, after, fields, resync, spareFrom, restoreOu, deleted, missedLines})
   * @param {{email: string}} tech
   * @param {Object} tx the transaction (id, when, action)
   * @param {Object} people email -> person
   * @param {Object} cur the device's GAdmin_Copy row
   * @param {{named: ?Object}} memo kept across the devices of one run
   * @return {{rows: Object[], q: Object, ou: ?Object, person: ?Object}} Log rows (field, old, new) and what to remember with the Waiting row
   */
  plan_: function (c, tech, tx, people, cur, memo) {
    var after = c.after;
    var person = after.person ? people[after.person] || null : null;
    var target = Plan.gadminTarget(after, person, cur.annotatedUser);
    var gf = Plan.googleFieldsFor(c); // only the Google fields this change feeds (D9, 2026-12-28)
    if (c.spareFrom && !after.person) target.annotatedUser = SummerWrite.spareText(c.spareFrom);
    if (!target.orgUnitPath && c.restoreOu && cur.orgUnit === c.restoreOu.from) target.orgUnitPath = c.restoreOu.to;
    var techRow = people[tech.email];
    var named = people;
    if (!c.resync && c.fields.some(function (f) { return f.field === 'person' && ((f.old && !people[f.old]) || (f['new'] && !people[f['new']])); })) {
      memo.named = memo.named || Object.assign({}, Views.formerMap(), people);
      named = memo.named;
    }
    var curLines = Plan.parseHistory(cur.notes);
    // c.unsent: the Undo of a change whose write never went out. Google Admin never saw that change, so the Undo adds no history line about it.
    var lines = c.resync ? (c.missedLines || []).filter(function (l) { return curLines.indexOf(l) < 0; })
      : c.unsent ? []
      : [Plan.historyLine(tx.when, Plan.phrase(tx.action, c.fields, named, !c.before && !c.deleted), techRow ? techRow.lastName : tech.email.split('@')[0])];
    target.notes = Plan.notesWithHistory(gf.text ? after.notes : Plan.deviceNotesPart(cur.notes), lines.concat(curLines));
    var rows = [];
    GAdminQueue.FIELDS_.forEach(function (f) {
      if (gf.fields.indexOf(f[0]) >= 0 && (cur[f[1]] || '') !== target[f[0]]) rows.push({ field: f[0], old: cur[f[1]] || '', 'new': target[f[0]] });
    });
    if (gf.fields.indexOf('orgUnitPath') >= 0 && target.orgUnitPath && target.orgUnitPath !== cur.orgUnit) rows.push({ field: 'orgUnitPath', old: cur.orgUnit || '', 'new': target.orgUnitPath });
    var q = { h: lines, gf: gf.fields, nt: gf.text ? 1 : 0 }; // the Waiting row remembers which Google fields it is for
    var pf = (c.fields || []).filter(function (f) { return f.field === 'person'; })[0];
    if (pf) q.pp = [pf.old || '', pf['new'] || '']; // who the record had before and has now: what Approve all may overwrite without asking (namesSomeoneElse_)
    if (c.spareFrom && !after.person) q.sp = target.annotatedUser;
    if (c.restoreOu) q.rs = c.restoreOu;
    return { rows: rows, q: q, ou: Actions.ouLine(c, { orgUnitPath: cur.orgUnit }, person), person: person };
  },

  /** What a delete would blank and deprovision in Google Admin, from the copy: Log rows (field, old, new). */
  retirePlan_: function (cur) {
    var rows = [];
    GAdminQueue.FIELDS_.slice(0, 3).forEach(function (f) { if (cur[f[1]]) rows.push({ field: f[0], old: cur[f[1]], 'new': '' }); });
    if (String(cur.status).toUpperCase() !== 'DEPROVISIONED') rows.push({ field: 'deprovision', old: cur.status || '', 'new': 'DEPROVISIONED' });
    return rows;
  },

  /** The Approval cell for a row queued now. */
  mark_: function () { return GAdminQueue.approval().needed ? 'wait' : ''; },

  /**
   * Whether a Waiting row is held for an admin's approval: marked so when it was queued, or queued while approval was not needed and approval is
   * needed now (an admin turned it on with writes waiting: those rows were never approved and must not be written by the switch-on).
   * @param {Object} w the Waiting row @param {boolean} needed GAdminQueue.approval().needed, read once by the caller
   */
  holds_: function (w, needed) { return w.approval === 'wait' || (needed && w.approval !== 'yes'); },

  /**
   * The Waiting row (a record for Store) of one queued device.
   * @param {boolean=} behind the device already has a row that needs an admin's approval: this one waits for it too (rule 71)
   */
  waitingRecord_: function (tx, serial, rows, q, deviceId, behind) {
    return { serial: serial, since: tx.when, txId: tx.id, tech: tx.tech, deviceId: deviceId || '', approval: behind ? 'wait' : GAdminQueue.mark_(), error: '', tries: '', lastTry: '',
      fields: JSON.stringify(Object.assign({ a: tx.action, rows: rows.map(function (r) { return { field: r.field, old: r.old, 'new': r['new'] }; }) }, q)) };
  },

  /** Adds one device's "waiting" Log rows and its Waiting row to the transaction (nothing is written yet). */
  enqueue_: function (tx, serial, person, rows, q, deviceId, behind) {
    tx.appends.push.apply(tx.appends, GAdminQueue.waitingLog_(tx, serial, person, rows));
    tx.appends.push({ tab: 'Waiting', record: GAdminQueue.waitingRecord_(tx, serial, rows, q, deviceId, behind) });
  },

  /** The "waiting" Log rows of one device's queued write. */
  waitingLog_: function (tx, serial, person, rows) {
    return rows.map(function (r) {
      return { tab: 'Log', record: { txId: tx.id, when: tx.when, tech: tx.tech, action: tx.action, serial: serial, person: person || '',
        system: 'GAdmin', field: r.field, old: r.old, 'new': r['new'], result: 'waiting' } };
    });
  },

  /**
   * The Waiting tab once, as the two sets queueing needs: the devices that wait at all (so the progress bar counts a device once, however
   * many changes queue it) and the ones with a row that needs an admin's approval (a new change for such a device waits behind it, rule 71).
   * @return {{any: Object, approval: Object}} serial -> true
   */
  waitingSets_: function () {
    var any = {}, approval = {}, needed = GAdminQueue.approval().needed;
    Store.read('Waiting').forEach(function (w) { any[w.serial] = true; if (GAdminQueue.holds_(w, needed)) approval[w.serial] = true; });
    return { any: any, approval: approval };
  },

  /** Whether a device the nightly copy does not list could still be in Google Admin: a Chromebook enrolled since last night (D18). */
  maybeInGoogle_: function (ctx, rec) {
    return Actions.deviceKind(ctx, rec.serial) === 'unknown' && rec.role !== 'equipment' && rec.role !== 'server';
  },

  // What the copy would say about a device it does not list: nothing (the queue plans against it; the drain reads Google Admin live).
  NO_COPY_: { deviceId: '', annotatedUser: '', annotatedLocation: '', assetId: '', notes: '', orgUnit: '', status: '', noCopy: true },

  /**
   * Queues the Google Admin half of many changes in the transaction `tx`, with no call to Google Admin: the Log's waiting rows and the
   * Waiting rows join the transaction's own commit, so the record, its Log and the queue are saved together or not at all. A device the
   * nightly copy does not list is queued too when it could be a Chromebook enrolled since last night (D18): the drain looks it up once.
   * A Windows device or a piece of equipment, which Google Admin never lists, is not queued (Audit shows what is wrong, if anything).
   * Call it where Actions.run holds the lock.
   * @param {Object} tx @param {Object} ctx Actions.context() @param {Object[]} changes as Actions.run takes them @param {{email: string}} tech
   * @return {{results: Object[], queued: number, fresh: number}} results as Actions.run reports them (gadmin 'waiting' with queued: true, 'same',
   *   'none', 'kept'); queued: devices queued; fresh: those that had no row waiting before (what the progress bar adds)
   */
  queue: function (tx, ctx, changes, tech, opts) {
    // Every queued device has its "waiting" Log rows from the moment of the save, also one that is written at once: a write that then fails, or
    // an execution that is killed, leaves the Log saying what waits. The Log page shows a waiting row only while no later row of it has an answer.
    var copies = GAdminQueue.copyBySerial_(), memo = {}, results = [], queued = 0, fresh = 0, waitRows = [];
    var sets = GAdminQueue.waitingSets_();
    var put = function (serial, person, rows, q, deviceId) {
      GAdminQueue.enqueue_(tx, serial, person, rows, q, deviceId, !!sets.approval[serial]);
      if (!sets.any[serial]) { sets.any[serial] = true; fresh++; }
      queued++;
      waitRows.push({ serial: serial, person: person || '', rows: rows });
    };
    changes.forEach(function (c) {
      var rec = c.after || c.before, serial = rec.serial;
      if (c.unadd) { results.push({ serial: serial, gadmin: 'kept', kept: true }); return; }
      var cur = copies[serial];
      var person = c.after && c.after.person ? ctx.people[c.after.person] || null : null;
      if (!cur) {
        if (!GAdminQueue.maybeInGoogle_(ctx, rec)) { results.push({ serial: serial, gadmin: 'none', ou: Actions.ouLine(c, null, person) }); return; }
        cur = GAdminQueue.NO_COPY_;
      }
      // The nightly copy only decides what the Log and the approve screen show; Google Admin is read when the write goes out (run_). A device the
      // copy shows as matching is not queued; an explicit "write the record" (resync) always is, since it exists to repair what the copy has not seen.
      if (!c.after) {
        var rows = GAdminQueue.retirePlan_(cur);
        if (!rows.length && !c.resync) { results.push({ serial: serial, gadmin: 'same' }); return; }
        put(serial, rec.person, rows, { rt: 1, pp: [rec.person || '', ''] }, cur.deviceId); // pp: whose device it was, for Approve all (namesSomeoneElse_)
        results.push({ serial: serial, gadmin: 'waiting', queued: true, held: sets.approval[serial] || undefined });
        return;
      }
      var p = GAdminQueue.plan_(c, tech, tx, ctx.people, cur, memo);
      if (!p.rows.length && !c.resync) { results.push({ serial: serial, gadmin: 'same', ou: p.ou }); return; }
      put(serial, rec.person, p.rows, p.q, cur.deviceId);
      results.push({ serial: serial, gadmin: 'waiting', queued: true, ou: p.ou, held: sets.approval[serial] || undefined });
    });
    return { results: results, queued: queued, fresh: fresh, waitRows: waitRows };
  },

  /**
   * The Advance grades step's queueing (T71): each listed device's annotated user and location that differ from the copy only in the
   * grade, written to the Log as waiting rows and queued. Reads the nightly copy, not Google Admin. The rows say `g` (grade only), so the
   * drain writes the grade and nothing else for a device these are the only rows of (job_).
   * @param {Object} tx @param {{serial: string, person: string}[]} list @param {Object} byEmail People by email @param {Object} bySerial Devices by serial
   * @return {{results: Object[], queued: number, fresh: number}}
   */
  queueAdvance: function (tx, list, byEmail, bySerial, opts) {
    var waitRows = [];
    var copies = GAdminQueue.copyBySerial_(), results = [], queued = 0, fresh = 0;
    var sets = GAdminQueue.waitingSets_();
    list.forEach(function (r) {
      var cur = copies[r.serial], d = bySerial[r.serial], p = byEmail[r.person];
      if (!cur || String(cur.status).toUpperCase() === 'DEPROVISIONED' || !d || !p) { results.push({ serial: r.serial, gadmin: 'none' }); return; }
      var person = Actions.person(p);
      var want = { annotatedUser: Core.annotatedUser(person), annotatedLocation: Core.annotatedLocation(d, person) };
      var rows = [];
      ['annotatedUser', 'annotatedLocation'].forEach(function (f) {
        if (Core.gradeOnlyDiff(cur[f], want[f])) rows.push({ field: f, old: cur[f] || '', 'new': want[f] });
      });
      if (!rows.length) { results.push({ serial: r.serial, gadmin: 'same' }); return; }
      GAdminQueue.enqueue_(tx, r.serial, r.person, rows, { h: [], g: 1, gf: Plan.GOOGLE_FEEDS.grade.slice() }, cur.deviceId, !!sets.approval[r.serial]);
      if (!sets.any[r.serial]) { sets.any[r.serial] = true; fresh++; }
      results.push({ serial: r.serial, gadmin: 'waiting', queued: true, held: sets.approval[r.serial] || undefined });
      waitRows.push({ serial: r.serial, person: r.person || '', rows: rows });
      queued++;
    });
    return { results: results, queued: queued, fresh: fresh, waitRows: waitRows };
  },

  /**
   * The Undo of Advance grades, queued like every other Google Admin write: each device gets a Waiting row that carries the old text itself (`ov`:
   * field -> {from: the text the run wrote, to: the text before it). The drain writes `to` only while Google Admin still holds `from` (a text
   * changed there since is left alone, rule 17), and only where no later change of the device writes the field from the record (job_).
   * @param {Object} tx @param {{serial: string, person: string, deviceId: string, rows: {field: string, old: string, new: string}[]}[]} items
   * @return {{results: Object[], queued: number, fresh: number}}
   */
  queueUndoAdvance: function (tx, items) {
    var sets = GAdminQueue.waitingSets_(), results = [], queued = 0, fresh = 0;
    items.forEach(function (it) {
      var ov = {};
      it.rows.forEach(function (r) { ov[r.field] = { from: r.old, to: r['new'] }; });
      GAdminQueue.enqueue_(tx, it.serial, it.person, it.rows, { h: [], ov: ov, gf: Object.keys(ov) }, it.deviceId, !!sets.approval[it.serial]);
      if (!sets.any[it.serial]) { sets.any[it.serial] = true; fresh++; }
      results.push({ serial: it.serial, gadmin: 'waiting', queued: true, held: sets.approval[it.serial] || undefined });
      queued++;
    });
    return { results: results, queued: queued, fresh: fresh };
  },

  /**
   * Writes these devices' queued rows now, inside the call that queued them (the one path: every change commits the record, its Log rows and
   * its Waiting rows together, then writes its own devices at once, under the claim the timed drain takes too). The devices go out in rounds
   * of the failure limit, so a run of failures that switches writes off stops the sending after the round it happened in.
   * A device whose rows are held (an admin has not approved them), parked, or found by neither round (the claim is held by another run, writes
   * switched off meanwhile) is left in the queue.
   * @param {string[]} serials @return {{jobs: Object, busy: boolean, off: boolean}} jobs: serial -> the drain's job (what was sent and how it went)
   */
  drainNow: function (serials) {
    var want = GAdminQueue.serialSet_(serials), tried = {}, out = { jobs: {}, busy: false, off: false, failed: false };
    for (var i = 0; i < 40; i++) {
      var r;
      try {
        r = GAdminQueue.drain({ serials: want, tried: tried, limit: GAdminQueue.failStop(), keepJobs: true, inline: true });
      } catch (e) {
        // The change is saved: whatever goes wrong now (the lock busy for ten seconds, a Sheets error, a Google Admin error nothing caught)
        // leaves the rest of it in the queue, never an error for the technician. The rounds that were written keep their answers.
        if (GAdminQueue.isBusy_(e)) out.busy = true; else out.failed = true;
        Debug.write('warn', 'gadmin queue', 'a write at once stopped, the rest waits in the queue: ' + Core.scrub(e && e.message));
        break;
      }
      (r.jobs || []).forEach(function (j) { out.jobs[j.serial] = j; });
      if (r.stopped) { out.busy = r.stopped === 'busy'; out.off = r.stopped === 'off'; break; }
      if (!r.devices || !r.more) break;
    }
    return out;
  },

  /**
   * After a commit that queued devices: remember how many new ones for the progress bar and start the drain.
   * @param {number} n devices queued @param {number=} fresh those that had no row waiting before (default: all of them)
   */
  queued: function (n, fresh) {
    fresh = fresh === undefined ? n : fresh;
    if (fresh > 0) GAdminQueue.noteQueued_(fresh);
    GAdminQueue.kick();
  },

  // --- progress (rule 90) ----------------------------------------------------------------------------------------------

  PROGRESS_KEY: 'GADMIN_QUEUE',

  total_: function () {
    try { return Number(JSON.parse(Settings.get(GAdminQueue.PROGRESS_KEY) || '{}').total) || 0; } catch (e) { return 0; }
  },

  /**
   * Changes the bar's total (devices queued since the queue was last empty) by `by`: read, add and save under the script lock, so two
   * changes saved at once cannot lose one. Never throws: a bar that cannot be updated must not fail a change that is already saved.
   */
  noteQueued_: function (by) {
    var go = function () { Settings.set(GAdminQueue.PROGRESS_KEY, JSON.stringify({ total: Math.max(0, GAdminQueue.total_() + by) })); };
    try { Jobs.locked(go); } catch (e) { try { go(); } catch (e2) { /* the bar is only a bar */ } }
  },

  /**
   * Where the queue stands, for the bar at the top of every page and for Management → Status.
   * @return {{waiting: number, total: number, written: number, approval: number, failed: number, off: boolean, why: string, draining: boolean}}
   *   waiting devices; total devices queued since the queue was last empty; devices waiting for an approval; devices whose last try failed
   */
  progress: function () {
    var rows = Store.read('Waiting');
    var devices = {}, approval = {}, failed = {}, needed = GAdminQueue.approval().needed;
    rows.forEach(function (w) {
      devices[w.serial] = true;
      if (GAdminQueue.holds_(w, needed)) approval[w.serial] = true;
      if (w.error) failed[w.serial] = true;
    });
    var waiting = Object.keys(devices).length;
    if (!waiting) {
      if (GAdminQueue.total_()) Settings.set(GAdminQueue.PROGRESS_KEY, '{}');
      return { waiting: 0, total: 0, written: 0, approval: 0, failed: 0, off: !Actions.switchOn(), why: '', draining: false };
    }
    var total = Math.max(GAdminQueue.total_(), waiting);
    return { waiting: waiting, total: total, written: total - waiting, approval: Object.keys(approval).length, failed: Object.keys(failed).length,
      off: !Actions.switchOn(), why: GAdminQueue.waitReason(), draining: Jobs.live(Jobs.load(GAdminQueue.JOB)) };
  },

  /**
   * What the bar at the top of every page needs: progress() with the one thing a technician may be told about approval (that it is waiting).
   * Never throws: a bar that cannot be read is no bar, not a page that cannot start.
   */
  bar: function () {
    try { return GAdminQueue.progress(); } catch (e) { return { waiting: 0, total: 0, written: 0, approval: 0, failed: 0, off: false, why: '', draining: false }; }
  },

  // --- starting the drain -----------------------------------------------------------------------------------------------

  /** Starts the timed drain when writes may go out and something waits that may be written. Never throws. */
  kick: function () {
    try {
      if (GAdminQueue.waitReason() === 'off') return false;
      if (!GAdminQueue.dueDevices_(Store.read('Waiting'), {}).due.length) return false;
      Jobs.start(GAdminQueue.JOB, {});
      return true;
    } catch (e) {
      if (!(e && e.alreadyRunning)) Debug.write('warn', 'gadmin queue', 'could not start the drain: ' + Core.scrub(e && e.message));
      return false;
    }
  },

  /**
   * The heartbeat's look at the queue (Jobs.tick, every minute): a write that was saved and then not worked on by anyone (the execution that saved
   * it was killed, a lock stayed busy, a start failed) is picked up here, so it never waits for the 2 a.m. run. Only a row nobody has tried
   * (no Last_Try) and that has waited SWEEP_MS counts: a row that failed is the retry rules' (tonight, Retry, three tries), not a minute-by-minute loop.
   * Starts the drain job when none is live. Never throws. @return {boolean} whether it started the job
   */
  sweep: function () {
    try {
      var rows = Store.read('Waiting'); // the one read of most heartbeats: an empty queue ends it
      if (!rows.length) return false;
      if (GAdminQueue.waitReason() === 'off') return false;
      var cutoff = new Date(now_().getTime() - GAdminQueue.SWEEP_MS).toISOString();
      var old = {};
      rows.forEach(function (w) { if (!w.lastTry && !w.error && w.since <= cutoff) old[w.serial] = true; });
      if (!Object.keys(old).length) return false;
      var due = GAdminQueue.dueDevices_(rows, {}).due.filter(function (s) { return old[s]; });
      if (!due.length) return false;
      if (Jobs.live(Jobs.load(GAdminQueue.JOB))) return false;
      Jobs.start(GAdminQueue.JOB, {});
      return true;
    } catch (e) {
      if (!(e && e.alreadyRunning)) Debug.write('warn', 'gadmin queue', 'the heartbeat could not look at the queue: ' + Core.scrub(e && e.message));
      return false;
    }
  },

  /**
   * The Jobs handler: one chunk of the drain. The job is done when no row is due that this run has not tried, decided from a fresh read of
   * Waiting after the chunk (rows saved while the chunk was sending are not forgotten: their kick found this job running and left them to
   * it). A chunk that finds another drain at work waits for the next run instead of ending the job.
   */
  chunk: function (state) {
    var c = state.cursor || { written: 0, failed: 0 };
    var r;
    try {
      r = GAdminQueue.drain({ since: state.started, limit: GAdminQueue.CHUNK_DEVICES });
    } catch (e) {
      // Somebody else holds the script lock for more than ten seconds (a bulk save, an import): not a bug, and the queue is untouched.
      // The job waits and the next run tries again; only a lock that stays busy for minutes ends it.
      if (!GAdminQueue.isBusy_(e)) throw e;
      c.busy = (c.busy || 0) + 1;
      state.cursor = c;
      if (c.busy > GAdminQueue.BUSY_PAUSES) throw e;
      state.pause = true;
      return state;
    }
    c.busy = 0;
    c.written += r.written;
    c.failed += r.failed;
    state.cursor = c;
    if (r.stopped === 'busy') { state.pause = true; return state; }
    if (r.stopped === 'off' || !GAdminQueue.dueLeft_(state.started)) state.done = true;
    return state;
  },

  /** Whether an error is "the lock was busy" (Store.withLock, Jobs.locked): wait and try again, never a reason to end a job. */
  isBusy_: function (e) { return !!e && e.name === 'UserError' && /^Busy\b/.test(String(e.message)); },

  /** Whether a drain holds the claim at this moment (some device's write may be in flight). */
  claimHeld_: function () {
    Settings.reload(); // the claim is another execution's to take: read what is in the service now
    var at = Date.parse(Settings.get('GADMIN_DRAINING'));
    return !!at && now_().getTime() - at < GAdminQueue.BUSY_MS;
  },

  claim_: function () {
    return Jobs.locked(function () {
      var at = Date.parse(Settings.get('GADMIN_DRAINING'));
      if (at && now_().getTime() - at < GAdminQueue.BUSY_MS) return false;
      Settings.set('GADMIN_DRAINING', now_().toISOString());
      return true;
    });
  },

  release_: function () { Settings.set('GADMIN_DRAINING', ''); },

  /**
   * The devices of a Waiting read that may be written now, in queue order.
   * @param {Object[]} all the Waiting rows @param {{since: ?string, tried: ?Object}} opts see drain
   * @return {{by: Object, due: string[]}} by: serial -> its rows; due: the serials
   */
  dueDevices_: function (all, opts) {
    var by = {}, order = [], needed = GAdminQueue.approval().needed;
    all.forEach(function (w) { if (!by[w.serial]) { by[w.serial] = []; order.push(w.serial); } by[w.serial].push(w); });
    var due = order.filter(function (s) {
      var rows = by[s];
      if (opts.serials && !opts.serials[s]) return false;
      if (rows.some(function (w) { return GAdminQueue.holds_(w, needed); })) return false; // an admin has not approved it
      if (!opts.parked) {
        // A row Google keeps refusing is parked by itself: only a Retry tries it again, and a later change of the device is written for its own
        // fields without it (its fields are not part of this device's job, and it is not told "refused" for them).
        rows = by[s] = rows.filter(function (w) { return !GAdminQueue.rowParked_(w); });
        if (!rows.length) return false;
      }
      if (opts.tried) return !opts.tried[s];
      return rows.every(function (w) { return !opts.since || !w.lastTry || w.lastTry < opts.since; });
    });
    return { by: by, due: due };
  },

  /** Whether one Waiting row has failed PARK_TRIES times. */
  rowParked_: function (w) { return Number(w.tries) >= GAdminQueue.PARK_TRIES; },

  /** Whether a device's Waiting rows are parked: every one has failed PARK_TRIES times (a new row for the device gets its own tries). */
  parked_: function (rows) {
    return rows.length > 0 && rows.every(function (w) { return Number(w.tries) >= GAdminQueue.PARK_TRIES; });
  },

  /** Whether any device is still due for a job run that began at `since`, from a fresh read of Waiting. */
  dueLeft_: function (since) {
    Store.forget(['Waiting']);
    return GAdminQueue.dueDevices_(Store.read('Waiting'), { since: since }).due.length > 0;
  },

  // --- the drain ---------------------------------------------------------------------------------------------------------

  /** A copy row (or Google's own device record) as the one shape the drain works with. */
  norm_: function (d, fromGoogle) {
    if (fromGoogle) {
      return { deviceId: d.deviceId || '', annotatedUser: d.annotatedUser || '', annotatedLocation: d.annotatedLocation || '', assetId: d.annotatedAssetId || '',
        notes: d.notes || '', orgUnit: d.orgUnitPath || '', status: d.status || '' };
    }
    return { deviceId: d.deviceId || '', annotatedUser: d.annotatedUser || '', annotatedLocation: d.annotatedLocation || '', assetId: d.assetId || '',
      notes: d.notes || '', orgUnit: d.orgUnit || '', status: d.status || '' };
  },

  /**
   * What the queued rows of one device say: the newest row's action, tech and transaction, every history line, the spare text, the OU to
   * restore, and whether every row is a grade-only row (Advance grades: the drain then writes the grade and nothing else).
   */
  meta_: function (rows) {
    var sorted = rows.slice().sort(function (a, b) { return a.since < b.since ? 1 : a.since > b.since ? -1 : 0; }); // newest first
    var m = { newest: sorted[0], action: 'Google Admin catch-up', h: [], sp: '', rs: null, person: '', gf: {}, ov: {}, nt: false };
    sorted.forEach(function (w, i) {
      var f = {};
      try { f = JSON.parse(w.fields || '{}'); } catch (e) { f = {}; }
      if (i === 0 && f.a) m.action = f.a;
      (f.h || []).forEach(function (l) { if (m.h.indexOf(l) < 0) m.h.push(l); });
      if (!m.sp && f.sp) m.sp = f.sp;
      if (!m.rs && f.rs) m.rs = f.rs;
      if (f.rt) m.rt = true;
      // The union of the Google fields the device's rows are for: 'full' (written whenever Google Admin differs from the record) or 'grade'
      // (every row that names the field is an Advance grades row: only the grade in the text is written).
      var rf = GAdminQueue.rowFields_(f);
      // 'ov': the Undo of Advance grades, which carries the text to put back (written while Google Admin still holds what the run wrote); a row that
      // writes the field from the record ('full') wins over it, the way it wins over a grade-only row.
      rf.fields.forEach(function (x) {
        if (f.ov && f.ov[x]) { if (!m.gf[x]) { m.gf[x] = 'ov'; m.ov[x] = f.ov[x]; } }
        else if (!f.g) m.gf[x] = 'full';
        else if (!m.gf[x]) m.gf[x] = 'grade';
      });
      if (rf.text) m.nt = true;
    });
    return m;
  },

  /**
   * The Google fields one Waiting row is for. A row queued by this code says so (`gf`; `nt`: the device notes text goes from the record too).
   * A row from the older code does not: it is for the fields it listed as waiting (what the approve screen showed), the notes text with them;
   * a row that lists none is the whole device, as that code wrote it.
   * @param {Object} f the row's parsed Fields JSON @return {{fields: string[], text: boolean}}
   */
  rowFields_: function (f) {
    var all = Plan.GADMIN_FIELDS;
    if (Array.isArray(f.gf)) return { fields: f.gf.filter(function (x) { return all.indexOf(x) >= 0; }), text: !!f.nt };
    var listed = [];
    (f.rows || []).forEach(function (r) { if (all.indexOf(r.field) >= 0 && listed.indexOf(r.field) < 0) listed.push(r.field); });
    if (!listed.length && !f.g) return { fields: all.slice(), text: true };
    return { fields: listed, text: listed.indexOf('notes') >= 0 };
  },

  /**
   * The Google fields the Waiting rows have queued for each device (Audit does not compare these: the tool itself is about to write them).
   * @param {Object[]} rows the Waiting rows @return {Object} serial -> { field: true }
   */
  queuedFields: function (rows) {
    var out = {};
    rows.forEach(function (w) {
      var f = {};
      try { f = JSON.parse(w.fields || '{}'); } catch (e) { f = {}; }
      if (f.rt) return;
      var m = out[w.serial] || (out[w.serial] = {});
      GAdminQueue.rowFields_(f).fields.forEach(function (x) { m[x] = true; });
    });
    return out;
  },

  /** What a record looked like when a job was worked out from it: a later change to the device changes this (see guard_ and save_). */
  stamp_: function (rec, deletedRec) {
    return rec ? 'r|' + rec.updated + '|' + rec.person : deletedRec ? 'd' : '-';
  },

  /**
   * Works out one device's writes from the record as it is now (never from what was queued) against what Google Admin holds (the copy).
   * @return {{kind: string, patch: ?Object, move: string, depro: boolean, rows: Object[]}} kind 'write', 'retire', 'same', 'none' or 'gone'
   */
  job_: function (serial, rows, ctx, cur) {
    var rec = ctx.bySerial[serial], del = Actions.deletedSerials(ctx)[serial], meta = GAdminQueue.meta_(rows);
    var job = { serial: serial, rows: rows, meta: meta, patch: null, move: '', depro: false, logs: [], confirmed: [], person: rec ? rec.person : '', stamp: GAdminQueue.stamp_(rec, del) };
    if (!rec && !del) { job.kind = 'gone'; return job; }
    if (!cur) { job.kind = 'none'; return job; }
    job.deviceId = cur.deviceId;
    job.cur = cur;
    if (rec) {
      if (String(cur.status).toUpperCase() === 'DEPROVISIONED') { job.kind = 'none'; return job; }
      var person = rec.person ? ctx.people[rec.person] || null : null;
      var target = Plan.gadminTarget(rec, person, cur.annotatedUser);
      var patch = {};
      // Only the Google fields the device's rows are for (the union of them, D9): a value typed by hand in another field stays. A field that
      // only Advance grades rows name ('grade') changes in the grade alone; anything else that differs there is not this run's to write.
      if (!rec.person && rec.role === 'spare' && meta.sp) target.annotatedUser = meta.sp;
      if (!target.orgUnitPath && meta.rs && cur.orgUnit === meta.rs.from) target.orgUnitPath = meta.rs.to;
      var curLines = Plan.parseHistory(cur.notes);
      var lines = meta.h.filter(function (l) { return curLines.indexOf(l) < 0; });
      target.notes = Plan.notesWithHistory(meta.nt ? rec.notes : Plan.deviceNotesPart(cur.notes), lines.concat(curLines));
      // A device that was tried before (its answer may have been lost): a queued field Google Admin already holds is confirmed in the Log (quietly),
      // so a write that landed with no answer does not stay "unknown" for good.
      var retried = rows.some(function (w) { return Number(w.tries) > 0; });
      var was = function (field) {
        var old = '';
        rows.slice().sort(function (a, b) { return a.since < b.since ? -1 : 1; }).forEach(function (w) {
          try { (JSON.parse(w.fields || '{}').rows || []).forEach(function (r) { if (!old && r.field === field) old = r.old || ''; }); } catch (e) { /* an older row */ }
        });
        return old;
      };
      GAdminQueue.FIELDS_.forEach(function (f) {
        var mode = meta.gf[f[0]];
        if (mode && mode !== 'ov' && retried && (cur[f[1]] || '') === target[f[0]] && (mode !== 'grade' || Core.gradeOnlyDiff(cur[f[1]] || '', target[f[0]]))) {
          job.confirmed.push({ field: f[0], old: was(f[0]), 'new': target[f[0]] });
        }
        if (mode === 'ov') { // the Undo of Advance grades: the old text goes back only while Google Admin still holds what the run wrote
          var o = meta.ov[f[0]];
          if ((cur[f[1]] || '') !== o.from) return;
          patch[f[0]] = o.to;
          job.logs.push({ field: f[0], old: cur[f[1]] || '', 'new': o.to, step: 'patch' });
          return;
        }
        if (!mode || (cur[f[1]] || '') === target[f[0]]) return;
        if (mode === 'grade' && !Core.gradeOnlyDiff(cur[f[1]] || '', target[f[0]])) return;
        patch[f[0]] = target[f[0]];
        job.logs.push({ field: f[0], old: cur[f[1]] || '', 'new': target[f[0]], step: 'patch' });
      });
      if (Object.keys(patch).length) job.patch = patch;
      if (meta.gf.orgUnitPath && retried && target.orgUnitPath && target.orgUnitPath === cur.orgUnit) job.confirmed.push({ field: 'orgUnitPath', old: was('orgUnitPath'), 'new': target.orgUnitPath });
      if (meta.gf.orgUnitPath && target.orgUnitPath && target.orgUnitPath !== cur.orgUnit) { job.move = target.orgUnitPath; job.logs.push({ field: 'orgUnitPath', old: cur.orgUnit || '', 'new': target.orgUnitPath, step: 'move' }); }
      job.kind = job.logs.length ? 'write' : 'same';
      return job;
    }
    // A deleted device (rules 11, 58): blank first, deprovision whether or not the blank took (rule 83).
    var blank = {};
    GAdminQueue.FIELDS_.slice(0, 3).forEach(function (f) {
      if (cur[f[1]]) { blank[f[0]] = ''; job.logs.push({ field: f[0], old: cur[f[1]], 'new': '', step: 'patch' }); }
    });
    if (Object.keys(blank).length) job.patch = blank;
    if (String(cur.status).toUpperCase() !== 'DEPROVISIONED') { job.depro = true; job.logs.push({ field: 'deprovision', old: cur.status || '', 'new': 'DEPROVISIONED', step: 'depro' }); }
    job.kind = job.logs.length ? 'retire' : 'same';
    return job;
  },

  errorText_: function (job) {
    var bad = job.logs.filter(function (r) { return r.result === 'refused' || r.result === 'unknown'; })[0];
    if (!bad) return '';
    var text = (bad.result === 'unknown' ? 'No clear answer for ' : 'Google Admin refused ') + bad.field + (bad.why ? ' (' + bad.why + ')' : '') + '.';
    return Core.scrub(text).slice(0, 200);
  },

  /**
   * What may still be sent for these jobs, from fresh reads of Waiting and Devices: a job whose Waiting rows are gone was rejected, and a
   * job whose record changed since it was worked out would write an older value over a newer change (a technician's own single-device
   * change writes straight to Google Admin). Each such job is marked `skip` ('rejected' or 'changed') and nothing is sent for it; a
   * 'changed' device keeps its rows and is worked out again from the record as it is then.
   * @param {Object[]} jobs @param {boolean=} rejectsOnly look only at Waiting (cheap, for the check before each chunk of 20 patches)
   * @return {Object} serial -> true for the jobs that may go ahead
   */
  guard_: function (jobs, rejectsOnly) {
    if (!jobs.length) return {}; // nothing to ask about: no read
    Store.forget(rejectsOnly ? ['Waiting'] : ['Waiting', 'Devices']);
    var there = {};
    Store.read('Waiting').forEach(function (w) { there[w.serial + '|' + w.txId + '|' + w.since] = true; });
    var devs = rejectsOnly ? null : Views.byKey(Store.read('Devices'), 'serial');
    var ok = {};
    jobs.forEach(function (j) {
      if (j.skip) return;
      if (!j.rows.some(function (w) { return there[w.serial + '|' + w.txId + '|' + w.since]; })) { j.skip = 'rejected'; return; }
      var now = !devs ? j.stamp : devs[j.serial] ? GAdminQueue.stamp_(devs[j.serial], null) : j.stamp === 'd' ? 'd' : '-';
      if (now !== j.stamp) { j.skip = 'changed'; return; }
      ok[j.serial] = true;
    });
    return ok;
  },

  /**
   * One round of the drain: takes the next devices whose rows may be written, works out their writes from the record now, sends them in
   * batches, then saves every result (Log rows under the transaction that queued the write, the copy, the Waiting rows) in one commit.
   * @param {{since: ?string, limit: ?number, tried: ?Object}} opts since: rows tried before this time (ISO) are due again (a job run);
   *   tried: serials this call has tried already (a "Write them now…" press); neither: every row
   * @return {{written: number, failed: number, none: number, more: boolean, stopped: string, devices: number}} more: due devices remain
   */
  drain: function (opts) {
    opts = opts || {};
    var out = { written: 0, failed: 0, none: 0, more: false, stopped: '', devices: 0 };
    if (!Actions.switchOn()) { out.stopped = 'off'; return out; }
    if (!GAdminQueue.claim_()) { out.stopped = 'busy'; return out; }
    try {
      Store.forget(['Waiting']);
      var d = GAdminQueue.dueDevices_(Store.read('Waiting'), opts);
      var take = d.due.slice(0, opts.limit || GAdminQueue.CHUNK_DEVICES);
      out.more = d.due.length > take.length;
      if (!take.length) return out;
      if (opts.tried) take.forEach(function (s) { opts.tried[s] = true; });
      var jobs = GAdminQueue.run_(take, d.by, !!opts.inline);
      GAdminQueue.saveKept_(jobs);
      if (opts.keepJobs) out.jobs = jobs;
      jobs.forEach(function (j) {
        if (j.kind === 'none' || j.kind === 'gone' || j.kind === 'gone-from-google') out.none++;
        else if (j.deferred) return; // rejected meanwhile, or changed meanwhile and worked out again next round: neither written nor failed
        else if (j.ok) out.written++;
        else out.failed++;
      });
      out.devices = take.length;
      // A failed-writes streak (rule 72) is counted after the save, in the order the devices went out. One failed call counts once.
      var seen = {};
      for (var i = 0; i < jobs.length; i++) {
        if (GAdminQueue.countFailure_(jobs[i], seen)) { out.stopped = 'off'; out.more = false; break; }
      }
      return out;
    } finally {
      GAdminQueue.release_();
    }
  },

  /**
   * Saves what a round did, trying again when the script lock is busy: the writes are in Google Admin already, and their results are in
   * memory only. (A save that still fails after the tries throws; the writes then show as "already matched" next round.)
   */
  saveKept_: function (jobs) {
    for (var attempt = 1; ; attempt++) {
      try { return GAdminQueue.save_(jobs); }
      catch (e) {
        if (!GAdminQueue.isBusy_(e) || attempt >= GAdminQueue.SAVE_TRIES) throw e;
        Utilities.sleep(GAdminQueue.SAVE_WAIT_MS * attempt);
      }
    }
  },
  SAVE_TRIES: 3,
  SAVE_WAIT_MS: 2000,

  /**
   * Counts one device for the streak, unless its only failures are those of a call another device already failed in (a whole batch that
   * timed out or was answered 503 is one failed call, not one for each of its 20 to 100 devices).
   * @param {Object} j the job @param {Object} seen the calls counted so far in this round
   * @return {boolean} true when this device tripped the switch
   */
  countFailure_: function (j, seen) {
    if (j.repeat) return GAdminQueue.note_(j.logs, { repeat: true }); // failed before: failing again is its own trouble, and takes no call's turn from a new device; a success still ends the run
    var cf = j.callFails;
    if (cf && !cf.untagged && cf.tags.length && cf.tags.every(function (k) { return seen[k]; })) return false;
    if (cf) cf.tags.forEach(function (k) { seen[k] = true; });
    return GAdminQueue.note_(j.logs);
  },

  /**
   * Google Admin's own record of each of these devices, read now and in batches (Services getDevices): the drain works out what to write from
   * what Google Admin holds at this moment, never from last night's copy, so a note or an Asset ID typed there since is seen first and kept
   * (ADR-0004: a change leaves the text it does not touch), a device enrolled again since the copy is written, and the Log's old values are true.
   * @param {Object} g the gadmin service @param {string[]} serials @param {Object} copies serial -> the nightly copy row (its device ID saves a search)
   * @return {Object} serial -> { result: 'done', device: ?record } or { result: 'unknown', status, reason, call }
   */
  read_: function (g, serials, copies) {
    var out = {};
    if (!serials.length) return out;
    var items = serials.map(function (s) { return { serial: s, deviceId: copies[s] && copies[s].deviceId ? copies[s].deviceId : '' }; });
    var res;
    try { res = g.getDevices(items); }
    catch (e) { res = items.map(function () { return { result: 'unknown', status: e.status || 0, reason: e.reason || '', call: 'thrown' }; }); }
    serials.forEach(function (s, i) { out[s] = res[i] || { result: 'unknown' }; });
    return out;
  },

  /** Works out and sends the writes of these devices; fills each job's results. */
  run_: function (serials, by, inline) {
    var g = Services.gadmin();
    var ctx = Actions.context();
    var copies = GAdminQueue.copyBySerial_();
    var deleted = Actions.deletedSerials(ctx);
    var reads = GAdminQueue.read_(g, serials.filter(function (s) { return ctx.bySerial[s] || deleted[s]; }), copies);
    var jobs = serials.map(function (s) {
      // A device already tried has failed before: its failing again is not a new failure for the switch-off (note_)
      var retry = by[s].some(function (w) { return Number(w.tries) > 0; });
      var rd = reads[s];
      if (rd && rd.result !== 'done') {
        return { serial: s, rows: by[s], meta: GAdminQueue.meta_(by[s]), logs: [{ field: 'read', old: '', 'new': '', result: 'unknown', status: rd.status }], kind: 'unread', person: '', repeat: retry, readCall: rd.call || '' };
      }
      var job = GAdminQueue.job_(s, by[s], ctx, rd && rd.device ? GAdminQueue.norm_(rd.device, true) : null);
      if (rd && !rd.device && job.kind === 'none') job.kind = 'gone-from-google';
      job.repeat = retry;
      job.inline = !!inline;
      return job;
    });
    var live = jobs.filter(function (j) { return j.kind === 'write' || j.kind === 'retire'; });
    var byJob = {};
    live.forEach(function (j) { byJob[j.serial] = j; });

    // 1. patches (a delete's blanks too), all together; the service asks before each chunk of 20 whether its devices are still wanted
    GAdminQueue.guard_(live);
    var patchJobs = live.filter(function (j) { return j.patch && !j.skip; });
    if (patchJobs.length) {
      var res;
      var items = patchJobs.map(function (j) { return { serial: j.serial, fields: j.patch, deviceId: j.deviceId }; });
      items.stillWanted = function (list) {
        var ok = GAdminQueue.guard_(list.map(function (s) { return byJob[s]; }), true);
        var out = {};
        list.forEach(function (s) { if (ok[s]) out[s] = true; });
        return out;
      };
      try { res = g.patchDevices(items); }
      catch (e) { res = patchJobs.map(function () { return { result: Actions.classify(e), reason: e.reason || '', call: 'thrown' }; }); }
      patchJobs.forEach(function (j, i) { j.patchRes = res[i] || { result: 'unknown' }; });
    }
    // 2. moves, one call for each target OU and 50 devices
    GAdminQueue.guard_(live.filter(function (j) { return j.move; }));
    var byOu = {};
    live.filter(function (j) { return j.move && !j.skip && j.kind !== 'gone-from-google'; }).forEach(function (j) { (byOu[j.move] = byOu[j.move] || []).push(j); });
    Object.keys(byOu).forEach(function (ou) {
      var list = byOu[ou], ids = {};
      list.forEach(function (j) { ids[j.serial] = j.deviceId; });
      var answers = {};
      try { g.moveDevices(list.map(function (j) { return j.serial; }), ou, ids).forEach(function (a) { answers[a.serial] = a; }); }
      catch (e) { list.forEach(function (j) { answers[j.serial] = { result: Actions.classify(e), reason: e.reason || '', call: 'thrown' }; }); }
      list.forEach(function (j) { j.moveRes = answers[j.serial] || { result: 'unknown' }; });
    });
    // 3. deprovision the deleted devices, one call for each 50. A blank Google Admin refused (or did not answer) does not hold the deprovision back
    // (rule 83): the device is deprovisioned anyway and a Log note says what was left on it (finish_).
    GAdminQueue.guard_(live.filter(function (j) { return j.depro; }));
    var dep = live.filter(function (j) { return j.depro && !j.skip && j.kind !== 'gone-from-google'; });
    if (dep.length) {
      var dr;
      try { dr = g.deprovisionDevices(dep.map(function (j) { return { serial: j.serial, deviceId: j.deviceId }; }), 'retiring_device'); }
      catch (e) { dr = dep.map(function () { return { result: Actions.classify(e), reason: e.reason || '', call: 'thrown' }; }); }
      dep.forEach(function (j, i) { j.depRes = dr[i] || { result: 'unknown' }; });
    }
    // 4. every job's Log rows and outcome
    jobs.forEach(function (j) { GAdminQueue.finish_(j); });
    return jobs;
  },

  /** Puts each result on the job's Log rows and says whether the device is finished (its Waiting rows go) or must stay. */
  finish_: function (j) {
    var res = { patch: j.patchRes, move: j.moveRes, depro: j.depRes };
    if (j.kind === 'unread') {
      j.ok = false; j.finished = false; j.error = 'Google Admin did not answer.';
      j.callFails = { tags: j.readCall ? ['read:' + j.readCall] : [], untagged: !j.readCall }; // devices of one failed read call count once
      return;
    }
    // A queued write that can never be written leaves the queue with one Log row saying why, so its "waiting" rows do not stay "waiting" for good.
    if (j.kind === 'gone' || j.kind === 'none') {
      var gone = j.kind === 'gone' ? 'not written: the device is no longer in the record'
        : j.cur && String(j.cur.status).toUpperCase() === 'DEPROVISIONED' ? 'not written: Google Admin shows it deprovisioned (re-enroll it there by hand)' : 'not written: Google Admin does not list it';
      j.logs = [{ field: 'write', old: '', 'new': gone, result: 'skipped', quiet: true }]; j.ok = false; j.finished = true; // 'skipped': not a failure, nothing for Audit or the streak
      return;
    }
    if (j.kind === 'gone-from-google') {
      j.kind = 'gone-from-google';
      j.logs = [{ field: 'write', old: '', 'new': 'not in Google Admin', result: 'skipped', quiet: true }];
      j.ok = false; j.finished = true;
      return;
    }
    if (j.kind === 'same') {
      j.logs = (j.confirmed || []).map(function (r) { return { field: r.field, old: r.old, 'new': r['new'], result: 'done', quiet: true }; })
        .concat([{ field: 'write', old: '', 'new': 'already matched the record', result: 'done', quiet: true }]);
      j.ok = true; j.finished = true;
      return;
    }
    // A step nothing was sent for (rejected, or the record changed since: guard_) has no result and no Log row; the device is not
    // finished (a rejected one has no rows left to keep).
    var unsent = !!j.skip;
    j.logs = j.logs.filter(function (r) {
      var a = res[r.step];
      if (a && a.result === 'skipped') { unsent = true; return false; }
      if (!a && j.skip) return false;
      r.result = a ? a.result : 'unknown';
      if (a && a.reason) r.why = a.reason;
      if (a && a.status) r.status = a.status;
      return true;
    });
    if (unsent) {
      j.deferred = true; j.ok = false; j.finished = false; j.error = '';
      if (!j.skip) j.skip = 'changed';
      return;
    }
    (j.confirmed || []).forEach(function (r) { j.logs.push({ field: r.field, old: r.old, 'new': r['new'], result: 'done', quiet: true }); });
    if (j.kind === 'retire') {
      // Rule 83: once the deprovision took (or was not needed) the delete is finished whatever the blank said; the Log note keeps what
      // was left on the device, and a refused blank is not one more failed write in the streak.
      var pr = j.patchRes && j.patchRes.result;
      if (j.patch && pr && pr !== 'done' && j.cur) j.note = Actions.leftOnDevice_(j.cur, pr === 'unknown' ? 'unknown' : 'refused');
      if (!j.depro || (j.depRes && j.depRes.result === 'done')) {
        j.logs.forEach(function (r) { if (r.step === 'patch' && r.result !== 'done') r.quiet = true; });
      }
    }
    var failing = j.logs.filter(function (r) { return !r.quiet && (r.result === 'refused' || r.result === 'unknown'); });
    j.ok = !failing.length;
    j.finished = j.ok;
    if (!j.ok) j.error = GAdminQueue.errorText_(j) || 'Google Admin did not take the write.';
    // Which failed steps belong to one failed call (a chunk or batch that failed as a whole), for the streak (countFailure_).
    var tags = [], untagged = false;
    failing.forEach(function (r) {
      var a = res[r.step];
      var k = a && a.call ? r.step + (r.step === 'move' ? '@' + j.move : '') + ':' + a.call : '';
      if (!k) untagged = true; else if (tags.indexOf(k) < 0) tags.push(k);
    });
    j.callFails = { tags: tags, untagged: untagged };
  },

  /** The transactions a device's Waiting rows belong to: who asked, what, and which GAdmin fields each queued. The newest is the one the results are logged under. */
  txsOf_: function (j) {
    var by = {}, order = [];
    j.rows.forEach(function (w) {
      var t = by[w.txId];
      if (!t) { t = by[w.txId] = { txId: w.txId, tech: w.tech, action: 'Google Admin catch-up', fields: {}, newest: w.txId === j.meta.newest.txId }; order.push(w.txId); }
      var f = {};
      try { f = JSON.parse(w.fields || '{}'); } catch (e) { f = {}; }
      if (f.a) t.action = f.a;
      (f.rows || []).forEach(function (r) { t.fields[r.field] = true; });
    });
    return order.map(function (k) { return by[k]; });
  },

  /** The Log rows an older transaction of a device gets for a write made together with a newer one: its own fields' results. */
  logsFor_: function (j, t) {
    var rows = j.logs.filter(function (r) { return (r.quiet && r.field === 'write') || t.fields[r.field]; });
    if (!rows.length && j.logs.length) {
      var bad = j.logs.filter(function (r) { return r.result === 'refused' || r.result === 'unknown'; })[0];
      rows = [{ field: 'write', old: '', 'new': 'written together with a later change', result: bad ? bad.result : 'done', quiet: true }];
    }
    return rows;
  },

  /**
   * Saves what a round did, in one commit under the lock: the Log rows (under each transaction that queued a write for the device, with
   * the time of the write), the nightly copy's new values, the Waiting rows of finished devices deleted and the others marked with their
   * error. Before it deletes anything it looks again at the record and at Waiting, inside the lock:
   *   - a device whose record changed while its write was on the way keeps its rows, untouched: the write may have landed over a newer
   *     direct change, so the next round works it out again from the record as it is by then;
   *   - a device whose rows are gone was rejected while its write was on the way: what went out is logged, with a note saying so.
   */
  save_: function (jobs) {
    var when = now_().toISOString();
    Store.withLock(function () {
      var waiting = Store.read('Waiting');
      var copies = {};
      Store.read('GAdmin_Copy').forEach(function (c) { if (!copies[c.serial]) copies[c.serial] = c; });
      var devs = Views.byKey(Store.read('Devices'), 'serial');
      var there = {};
      waiting.forEach(function (w) { there[w.serial + '|' + w.txId + '|' + w.since] = true; });
      var change = { appends: [], updates: [], deletes: [] }, recs = {};
      jobs.forEach(function (j) {
        var n = j.meta.newest;
        var mine = {};
        j.rows.forEach(function (w) { mine[w.txId + '|' + w.since] = true; });
        var stale = j.stamp !== undefined && j.skip !== 'rejected' &&
          (devs[j.serial] ? GAdminQueue.stamp_(devs[j.serial], null) : j.stamp === 'd' ? 'd' : '-') !== j.stamp;
        var rejected = j.logs.length && !j.rows.some(function (w) { return there[w.serial + '|' + w.txId + '|' + w.since]; });
        GAdminQueue.txsOf_(j).forEach(function (t) {
          (t.newest ? j.logs : GAdminQueue.logsFor_(j, t)).forEach(function (r) {
            change.appends.push({ tab: 'Log', record: { txId: t.txId, when: when, tech: t.tech, action: t.action, serial: j.serial, person: j.person || '',
              system: 'GAdmin', field: r.field, old: r.old, 'new': r['new'], result: r.result || 'unknown' } });
          });
        });
        j.logs.forEach(function (r) {
          if (r.result === 'done' && Actions.COPY_FIELD[r.field] && copies[j.serial]) {
            var rec = recs[j.serial] || (recs[j.serial] = Object.assign({}, copies[j.serial]));
            rec[Actions.COPY_FIELD[r.field]] = r['new'];
          }
        });
        // Rule 83: one more Log row, system "Note", for what a refused blank left on a deleted device.
        if (j.note) change.appends.push({ tab: 'Log', record: { txId: n.txId, when: when, tech: n.tech, action: j.meta.action, serial: j.serial, person: j.person || '',
          system: 'Note', field: 'note', old: '', 'new': j.note, result: 'done' } });
        if (rejected) change.appends.push({ tab: 'Log', record: { txId: n.txId, when: when, tech: n.tech, action: j.meta.action, serial: j.serial, person: j.person || '',
          system: 'GAdmin', field: 'write', old: 'rejected', 'new': 'sent before the reject reached it', result: 'done' } });
        if (stale || j.deferred) return; // the rows stay as they are: due again, worked out afresh next round
        waiting.forEach(function (w) {
          if (w.serial !== j.serial || !mine[w.txId + '|' + w.since]) return;
          if (j.finished) change.deletes.push({ tab: 'Waiting', row: w._row });
          else change.updates.push({ tab: 'Waiting', row: w._row, record: Object.assign({}, w, { error: j.error || '', tries: String((Number(w.tries) || 0) + 1), lastTry: when }) });
        });
      });
      Object.keys(recs).forEach(function (s) { change.updates.push({ tab: 'GAdmin_Copy', row: copies[s]._row, record: recs[s] }); });
      Store.commit(change);
      // The queue is empty again: the progress bar starts from nothing for the next run (rule 90). Inside the lock, so no change can queue between.
      var left = Store.read('Waiting').length;
      if (!left && GAdminQueue.total_()) Settings.set(GAdminQueue.PROGRESS_KEY, '{}');
    });
  },

  // --- "Write them now…" -------------------------------------------------------------------------------------------------

  /**
   * Management → Status → "Write them now…": drains every waiting device that may be written (not the ones that still need approval),
   * failed ones too, each device once, inside a time budget. Rounds are as the job's chunks are.
   * @return {{ok: boolean, done: number, left: number, message: string}}
   */
  catchUp: function () {
    if (!Actions.switchOn()) throw Debug.userError('Turn Google Admin writes on first.');
    if (!Store.read('Waiting').length) return { ok: true, done: 0, left: 0, message: 'Nothing waits.' };
    var t0 = now_().getTime(), tried = {}, totals = { written: 0, failed: 0, none: 0 }, stopped = '', busy = false;
    for (;;) {
      var r = GAdminQueue.drain({ tried: tried, limit: GAdminQueue.CHUNK_DEVICES });
      totals.written += r.written; totals.failed += r.failed; totals.none += r.none;
      if (r.stopped === 'busy') busy = true;
      if (r.stopped) { stopped = r.stopped; break; }
      if (!r.devices || !r.more || now_().getTime() - t0 > GAdminQueue.CATCH_UP_MS) break;
    }
    var p = GAdminQueue.progress();
    var plural = function (n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); };
    var message = busy ? 'Google Admin is being written to at this moment (a change that is being saved, the timed run, or a run that was cut off and frees itself within ' + Math.round(GAdminQueue.BUSY_MS / 60000) + ' minutes): its progress is the bar at the top of the page. Try again in a minute.'
      : 'Wrote ' + plural(totals.written, 'device') + '.' + (totals.failed ? ' ' + plural(totals.failed, 'device') + ' failed: the list below says why.' : '') +
        (stopped === 'off' ? ' Google Admin writes were switched off on the way (see the top of this page).' : '') +
        (p.approval ? ' ' + plural(p.approval, 'device') + (p.approval === 1 ? ' needs' : ' need') + ' an admin\u2019s approval first.' : '') +
        (GAdminQueue.parkedCount_() ? ' ' + plural(GAdminQueue.parkedCount_(), 'device') + ' that Google Admin keeps refusing ' + (GAdminQueue.parkedCount_() === 1 ? 'is' : 'are') + ' parked: Retry on its line tries again.' : '');
    return { ok: true, done: totals.written, failed: totals.failed, left: p.waiting, message: message, gq: p.waiting ? p : null };
  },

  /** How many devices are parked: Google Admin refused every one of their waiting writes PARK_TRIES times. */
  parkedCount_: function () {
    var by = {};
    Store.read('Waiting').forEach(function (w) { (by[w.serial] = by[w.serial] || []).push(w); });
    return Object.keys(by).filter(function (s) { return GAdminQueue.parked_(by[s]); }).length;
  },

  /**
   * "Retry" on a parked device (Management \u2192 Status, or its Audit finding): its waiting rows start their tries again and are written at
   * once, inside the call, from the record as it is now. A device that fails again is parked again after PARK_TRIES more tries.
   * @param {{email: string}} tech @param {string[]} serials @return {Object} as list(), with ok, done, failed and a message
   */
  retry: function (tech, serials) {
    var want = GAdminQueue.serialSet_(serials);
    var tx = Store.tx(tech.email, 'Retry Google Admin writes');
    var n = Store.withLock(function () {
      var seen = {}, updates = [];
      Store.read('Waiting').forEach(function (w) {
        if (!want[w.serial] || !(w.error || Number(w.tries) > 0)) return;
        updates.push({ tab: 'Waiting', row: w._row, record: Object.assign({}, w, { error: '', tries: '', lastTry: '' }) });
        if (!seen[w.serial]) { seen[w.serial] = true; tx.log({ serial: w.serial, system: 'GAdmin', field: 'write', old: 'parked', 'new': 'retry', result: 'done' }); }
      });
      if (!updates.length) return 0;
      tx.updates = updates;
      Store.commit(tx);
      return Object.keys(seen).length;
    });
    if (!n) return Object.assign(GAdminQueue.list(), { ok: true, done: 0, failed: 0, message: 'Nothing to try again: those devices have no failed write waiting.' });
    var r = GAdminQueue.drain({ serials: want, tried: {}, parked: true, limit: GAdminQueue.CHUNK_DEVICES });
    var message = r.stopped === 'busy' ? 'Google Admin is being written to at this moment (a change being saved, the timed run, or a run that was cut off and frees itself within ' + Math.round(GAdminQueue.BUSY_MS / 60000) + ' minutes): the writes will be tried there, or press Try again in a minute.'
      : r.stopped === 'off' ? 'Google Admin writes are off: turn them on first. The tries start again from the next run.'
      : 'Tried ' + n + (n === 1 ? ' device' : ' devices') + ': ' + r.written + ' written' + (r.failed ? ', ' + r.failed + ' failed again (the list says why)' : '') + '.';
    return Object.assign(GAdminQueue.list(), { ok: true, done: r.written, failed: r.failed, message: message });
  },

  // --- Approve and Reject (rule 71) ------------------------------------------------------------------------------------

  /** "annotated user: A \u2192 B" lines for a device's waiting writes, the newest row's value for each field. */
  changes_: function (rows) {
    var by = {}, order = [];
    rows.slice().sort(function (a, b) { return a.since < b.since ? -1 : a.since > b.since ? 1 : 0; }).forEach(function (w) {
      var f = {};
      try { f = JSON.parse(w.fields || '{}'); } catch (e) { f = {}; }
      (f.rows || []).forEach(function (r) { if (!(r.field in by)) order.push(r.field); by[r.field] = r; });
    });
    return order.map(function (k) { return { field: k, old: by[k].old, 'new': by[k]['new'] }; });
  },

  /**
   * Every waiting write for Management → Status: one entry for each device with what changes, whether it needs approval, and its last error.
   * @param {string=} query a search: only devices whose serial, model, action or technician hold it are listed (the first LIST_MAX of them)
   * @return {{total: number, matched: number, query: string, asOf: string, devices: Object[], approval: Object, progress: Object}} devices is cut to LIST_MAX;
   *   total counts every waiting device whatever the query; matched counts the devices the query found; asOf is the moment this list was read (Approve all
   *   approves what waited then and nothing newer)
   */
  list: function (query) {
    var asOf = now_().toISOString();
    var rows = Store.read('Waiting');
    var by = {}, order = [];
    rows.forEach(function (w) { if (!by[w.serial]) { by[w.serial] = []; order.push(w.serial); } by[w.serial].push(w); });
    var models = {}, states = {};
    Store.read('GAdmin_Copy').forEach(function (c) { if (by[c.serial] && !states[c.serial]) states[c.serial] = c.status; if (by[c.serial] && c.model && !models[c.serial]) models[c.serial] = c.model; });
    Store.read('Devices').forEach(function (d) { if (by[d.serial] && d.model) models[d.serial] = d.model; });
    var q = String(query == null ? '' : query).trim().toLowerCase().slice(0, 60);
    var found = order;
    if (q) {
      found = order.filter(function (s) {
        if (s.toLowerCase().indexOf(q) >= 0 || String(models[s] || '').toLowerCase().indexOf(q) >= 0) return true;
        var meta = GAdminQueue.meta_(by[s]);
        return String(meta.action).toLowerCase().indexOf(q) >= 0 || String(meta.newest.tech || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    var needed = GAdminQueue.approval().needed;
    var others = GAdminQueue.namesSomeoneElse_(rows.filter(function (w) { return by[w.serial].some(function (x) { return GAdminQueue.holds_(x, needed); }); }));
    var devices = found.slice(0, GAdminQueue.LIST_MAX).map(function (s) {
      var rs = by[s], newest = rs.slice().sort(function (a, b) { return a.since < b.since ? 1 : a.since > b.since ? -1 : 0; })[0];
      var meta = GAdminQueue.meta_(rs);
      return { serial: s, model: models[s] || '', since: newest.since, txId: newest.txId, tech: newest.tech, action: meta.action,
        approval: rs.some(function (w) { return GAdminQueue.holds_(w, needed); }) ? 'wait' : '', error: (rs.filter(function (w) { return w.error; })[0] || {}).error || '',
        tries: Math.max.apply(null, rs.map(function (w) { return Number(w.tries) || 0; })), changes: GAdminQueue.changes_(rs),
        parked: GAdminQueue.parked_(rs), other: others[s] || '',
        parkedRows: rs.filter(GAdminQueue.rowParked_).length, // an earlier write of the device that Google Admin keeps refusing: it waits for a Retry, a later change is written without it
        deprovisioned: !meta.rt && String(states[s] || '').toUpperCase() === 'DEPROVISIONED' }; // a write that can never be written: Google Admin shows the device deprovisioned
    });
    var parkedN = order.filter(function (s) { return GAdminQueue.parked_(by[s]); }).length;
    return { total: order.length, matched: found.length, query: q, asOf: asOf, devices: devices, approval: GAdminQueue.approval(), progress: GAdminQueue.progress(), otherCount: Object.keys(others).length, parked: parkedN };
  },

  /**
   * The waiting devices whose Google Admin annotated user names someone the tool did not put there and is not about to replace: an open
   * "GAdmin names a different user" finding of Audit whose name is neither the record's person nor a person the waiting changes move
   * from or to (for a waiting delete: the person the device had). Approving such a write would put the record's name over that one, or
   * deprovision a device Google Admin gives to someone else, so "Approve all" leaves these out and an admin approves
   * each one by one, having looked (decision D1, ADR-0005 rules 70, 71). A device whose waiting change unassigns or reassigns it, and
   * whose Google Admin still names the person it had, is the ordinary case and is not marked; nor is one whose waiting writes do not
   * include the annotated user (D9: only the fields a change touches are written).
   * @param {Object[]} rows the Waiting rows of the devices to look at @return {Object} serial -> the email Google Admin names
   */
  namesSomeoneElse_: function (rows) {
    var out = {};
    var expected = {}, deleting = {};
    rows.forEach(function (w) {
      var f = {};
      try { f = JSON.parse(w.fields || '{}'); } catch (x) { f = {}; }
      if (f.rt) deleting[w.serial] = true; // a waiting delete: the one write that cannot be taken back (a deprovisioned Chromebook is enrolled again by hand)
      // A waiting change that writes no annotated user (a notes edit, say) cannot put the record's name over Google Admin's: nothing to look at.
      if (GAdminQueue.rowFields_(f).fields.indexOf('annotatedUser') < 0) return;
      var e = expected[w.serial] || (expected[w.serial] = {});
      (f.pp || []).forEach(function (p) { if (p) e[p] = true; });
    });
    if (!Object.keys(expected).length) return out;
    var on = Audit.flags().some(function (f) { return f.id === 'annotated' && f.on; });
    if (!on) return out;
    var peopleRows = Store.read('People'), ix = Audit.peopleIndex(peopleRows);
    var techs = Views.byKey(Store.read('Techs'), 'email');
    var hidden = Views.byKey(Store.read('Audit_Hidden').filter(function (h) { return !h.until || h.until >= today_(); }), 'findingId');
    var devs = {};
    Store.read('Devices').forEach(function (d) { if (expected[d.serial]) devs[d.serial] = d; });
    // A deleted device is not in Devices and holds no person: whoever Google Admin names on it besides the person it had is someone else's.
    Object.keys(deleting).forEach(function (s) { if (expected[s] && !devs[s]) devs[s] = { serial: s, person: '' }; });
    Store.read('GAdmin_Copy').forEach(function (c) {
      var d = devs[c.serial];
      if (!d || out[c.serial] || c.status === 'DEPROVISIONED') return;
      var named = Audit.namedUser(c.annotatedUser, peopleRows, techs, ix);
      if (!named || named === d.person || expected[c.serial][named]) return;
      if (hidden['annotated:' + d.serial] || hidden['device:annotated:' + d.serial] || (d.person && hidden['person:annotated:' + d.person])) return; // a hidden finding is not open
      out[c.serial] = named;
    });
    return out;
  },

  /**
   * Marks the chosen waiting devices (null: every one that needs it, except those where Google Admin names someone else, which an admin
   * approves one by one: D1) as approved, in one Log transaction, and starts the drain.
   */
  approve: function (tech, serials, asOf) {
    var fill = Schools.refusal(); // an Approve would date the first live run on made-up schools
    if (fill) throw Debug.userError(fill);
    // asOf: the moment of the list the admin was shown (list().asOf). Approve all approves the rows that waited then and nothing newer.
    asOf = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(String(asOf || '')) ? String(asOf) : '';
    var shown = function (w) { return !asOf || w.since <= asOf; };
    var want = serials ? GAdminQueue.serialSet_(serials) : null, heldBack = 0, needed = GAdminQueue.approval().needed;
    if (!want) {
      var waits = {};
      var asking = Store.read('Waiting').filter(function (w) { if (GAdminQueue.holds_(w, needed) && shown(w)) waits[w.serial] = true; return GAdminQueue.holds_(w, needed) && shown(w); });
      var other = GAdminQueue.namesSomeoneElse_(asking);
      want = {};
      Object.keys(waits).forEach(function (s) { if (other[s]) heldBack++; else want[s] = true; });
    }
    var left = heldBack ? ' ' + heldBack + (heldBack === 1 ? ' device was' : ' devices were') + ' left out: Google Admin names someone else on ' + (heldBack === 1 ? 'it' : 'them') +
      ', so ' + (heldBack === 1 ? 'it needs' : 'they need') + ' an Approve of ' + (heldBack === 1 ? 'its' : 'their') + ' own.' : '';
    var tx = Store.tx(tech.email, 'Approve Google Admin writes');
    var n = Store.withLock(function () {
      var seen = {}, updates = [];
      Store.read('Waiting').forEach(function (w) {
        if (!GAdminQueue.holds_(w, needed) || (want && !want[w.serial]) || (!serials && !shown(w))) return;
        updates.push({ tab: 'Waiting', row: w._row, record: Object.assign({}, w, { approval: 'yes' }) });
        if (!seen[w.serial]) {
          seen[w.serial] = true;
          tx.log({ serial: w.serial, system: 'GAdmin', field: 'approval', old: 'waiting', 'new': 'approved', result: 'done' });
        }
      });
      if (!updates.length) return 0;
      tx.updates = updates;
      Store.commit(tx);
      return Object.keys(seen).length;
    });
    // Changes that arrived after the list was drawn were not approved: say so, so the admin looks at them first.
    var arrived = 0;
    var arrivedText = function () {
      if (!asOf || serials) return '';
      var late = {};
      Store.read('Waiting').forEach(function (w) { if (GAdminQueue.holds_(w, needed) && w.since > asOf) late[w.serial] = true; });
      arrived = Object.keys(late).length;
      return arrived ? ' ' + arrived + (arrived === 1 ? ' device' : ' devices') + ' arrived after the list you saw was drawn and still ' + (arrived === 1 ? 'waits' : 'wait') + ' for approval: look at ' + (arrived === 1 ? 'it' : 'them') + ' in the list now.' : '';
    };
    if (!n) { var none = arrivedText(); return Object.assign(GAdminQueue.list(), { ok: true, changed: 0, heldBack: heldBack, arrived: arrived, message: (heldBack ? 'Nothing was approved.' + left : 'Nothing was waiting for approval' + (none ? ' in the list you saw.' : '.')) + none }); }
    // The first approval is the first live run: the week of approvals counts from today (rule 71). The drain starts either way.
    var undated = '';
    try {
      var v = GAdminQueue.values_();
      if (v.needApproval === 'yes' && !v.liveFrom) District.save(tech, { liveFrom: today_() });
    } catch (e) {
      // The rows are approved: a lock that stayed busy while dating the week is no error for the admin (the next Approve dates it); any other failure is.
      if (!GAdminQueue.isBusy_(e)) throw e;
      undated = ' The first live run could not be dated just now (the lock was busy): the next Approve dates it.';
    } finally {
      GAdminQueue.kick();
    }
    var more = arrivedText() + undated;
    return Object.assign(GAdminQueue.list(), { ok: true, changed: n, heldBack: heldBack, arrived: arrived, message: n + (n === 1 ? ' device approved' : ' devices approved') + '. Google Admin is catching up.' + left + more });
  },

  /** Takes the chosen waiting devices (null: all) out of the queue. The record stays as it is; Audit then lists the difference. Logged. */
  reject: function (tech, serials) {
    var want = serials ? GAdminQueue.serialSet_(serials) : null;
    var tx = Store.tx(tech.email, 'Reject Google Admin writes');
    var n = Store.withLock(function () {
      var seen = {}, rows = [];
      Store.read('Waiting').forEach(function (w) {
        if (want && !want[w.serial]) return;
        rows.push(w._row);
        if (!seen[w.serial]) {
          seen[w.serial] = true;
          tx.log({ serial: w.serial, system: 'GAdmin', field: 'write', old: 'waiting', 'new': 'rejected', result: 'rejected' });
        }
      });
      if (!rows.length) return 0;
      rows.forEach(function (r) { tx.del('Waiting', r); });
      Store.commit(tx);
      return Object.keys(seen).length;
    });
    if (n) GAdminQueue.noteQueued_(-n);
    return Object.assign(GAdminQueue.list(), { ok: true, changed: n, message: n ? n + (n === 1 ? ' device rejected' : ' devices rejected') + '. The record is as it was; Audit lists what Google Admin differs on.' : 'Nothing was waiting.' });
  },

  serialSet_: function (serials) {
    var set = {};
    [].concat(serials).forEach(function (s) { set[Actions.serial(s)] = true; });
    return set;
  },

  // --- failed writes in a row (rule 72) ----------------------------------------------------------------------------------

  FAILS_KEY: 'GADMIN_FAILS',

  fails: function () {
    try { return Number(JSON.parse(Settings.get(GAdminQueue.FAILS_KEY) || '{}').n) || 0; } catch (e) { return 0; }
  },

  resetFails: function () { if (Settings.get(GAdminQueue.FAILS_KEY)) Settings.set(GAdminQueue.FAILS_KEY, '{}'); },

  /**
   * Counts one device's Google Admin result for the streak: a success ends it, a refused or unknown write adds to it, waiting rows and
   * quiet bookkeeping rows are not writes. At the District setting's number in a row the tool switches Google Admin writes off by itself
   * and emails the alert addresses.
   * @param {{field: string, result: string, quiet: ?boolean}[]} rows the device's Log rows
   * @return {boolean} true when this device tripped the switch
   */
  note_: function (rows, opts) {
    var writes = rows.filter(function (r) { return !r.quiet && r.result !== 'waiting'; });
    if (!writes.length) return false;
    var bad = writes.filter(function (r) { return r.result === 'refused' || r.result === 'unknown'; });
    if (!bad.length) { GAdminQueue.resetFails(); return false; }
    // Only a first failure that says something is wrong beyond this device counts: Google Admin not answering (unknown) or not letting the
    // tool in (401, 403). A device Google refuses for its own reasons (400, 404, 409 ...), and a row that has failed before, is the
    // device's own trouble: the row is parked after PARK_TRIES tries and Audit says so, and the run of failures neither grows nor ends.
    if (opts && opts.repeat) return false;
    var counts = bad.filter(GAdminQueue.outage_);
    if (!counts.length) return false;
    var n = GAdminQueue.fails() + 1;
    var last = counts[0];
    Settings.set(GAdminQueue.FAILS_KEY, JSON.stringify({ n: n, last: last.field + ' ' + last.result }));
    if (n < GAdminQueue.failStop() || !Actions.switchOn()) return false;
    GAdminQueue.trip_(n, last);
    return true;
  },

  /** Whether a failed Log row speaks of an outage, not of one device: no clear answer (5xx, timeout), or the tool is not allowed in (401, 403 that is no rate limit). */
  outage_: function (r) {
    if (r.result === 'unknown') return true;
    if (r.status === 401 || r.status === 403) return true;
    return !r.status && /^(forbidden|unauthorized|authError|insufficientPermissions|required)$/i.test(String(r.why || ''));
  },

  trip_: function (n, last) {
    var why = n + ' Google Admin writes failed in a row (the last: ' + Core.scrub(last.field + ' ' + last.result) + ').';
    try { Actions.setWrites(GAdminQueue.SYSTEM, false, why); } catch (e) { Debug.write('warn', 'gadmin queue', 'could not switch writes off: ' + Core.scrub(e && e.message)); return; }
    GAdminQueue.mail_('\u2019Gansett Tech Inventory: Google Admin writes were switched off',
      'The tool switched Google Admin writes off by itself at ' + now_().toISOString() + ': ' + why + '\n\n' +
      'Every change is still saved in the master record and the Log, and its Google Admin half is saved in the queue with it, so it waits there: nothing is lost. ' +
      'Management \u2192 Status shows what waits and why, and turns writes back on; what waits is then written from the master record as it is by then.');
  },

  /** The one way the tool sends mail: to the alert addresses, never a name. Blank setting: nothing is sent. */
  mail_: function (subject, body) {
    var to = GAdminQueue.alertTo();
    if (!to.length) return false;
    try { Services.mail().send({ to: to, subject: subject, body: body }); return true; } catch (e) {
      Debug.write('warn', 'gadmin queue', 'alert email failed: ' + Core.scrub(e && e.message));
      return false;
    }
  }
};
