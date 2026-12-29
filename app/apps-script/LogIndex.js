// LogIndex: what keeps the Log's calls from reading all of it (round 2 architecture review M6).
//
// The Log keeps six years (ADR-0005 rule 16), about 500,000 rows, and nothing in it is ever changed: rows are only added at the end, and
// only Remove old Log rows takes some away. So a summary of the rows up to row N stays true for ever, and a call needs to read only the
// rows after N. Two summaries are kept, each in a tab of its own (Schema.js), each as its own "covers rows 2 to N":
//
//   Log_Checkpoint  Audit's look-back: for each device the latest row of each kind (Audit.foldRow_), folded up to row N. Audit reads that and
//                   the rows after N, and folds those in: the same answer as folding every row, which is what it does when no summary fits.
//   Log_Index       the Log rows that name each serial and each person (a shard per hash of the name, so one name is one cell), and for each
//                   block of Log rows the lowest and highest Tx_Id in it (a Tx_Id is a time stamp, so a transaction is in a block or two).
//                   The device page, the person page and Undo ask Store.logRowsOf for the rows of one name or one transaction; the
//                   answer is the index's rows up to N plus a scan of one column after N: the same rows a scan of the whole column finds.
//
// A summary is used only while it fits the Log: its "covers" is not past the Log's last row, a fingerprint of row N and a handful of
// others (rows 2 and N and six between) is the same as when it was written, and the code that built it is the code that reads it (a hash
// of the fold's own source, kept in the header's shape: versionOf_). Remove old Log rows moves every row number and empties both
// summaries in the same write; a hand-deleted or restored Log fails the fingerprint; both then read the Log itself, as before the
// summaries existed, and the nightly job (job "log-index", a few thousand rows a second) builds them again, a chunk at a time. A tab
// that does not exist (a Sheet from before them) is the same as an empty one. Nothing is read, built or written for a Log shorter than MIN_ROWS, and the tabs are made only when the first one is written.
//
// What a summary holds is already in the Log tab of the same Sheet: Audit's look-back keeps the Google Admin fields the tool last wrote
// (the annotated user text among them), the index keeps serials, email addresses and row numbers, and neither goes anywhere else.

var LogIndex = {
  // The ONE number that says when the summaries are used. A Log shorter than this is read whole (a column of 150,000 rows is 150,000
  // cells, about a second): nothing builds, reads or repairs either summary and their two tabs are not even made. Below it the summaries
  // cost as much as they save (a device page reads one column fewer and pays an extra header read and a fingerprint) and every
  // deployment that changes the fold was a risk for nothing. Infinity switches the summaries off. Management -> Status shows the Log's
  // size and says when this switches on (LogSize.status).
  MIN_ROWS: 150000,
  CHUNK_ROWS: 100000,     // the most rows one job chunk adds to a summary
  SAVE_TAIL: 2000,        // an Audit call that had to read this many rows past the checkpoint saves a newer one
  CELL_CHARS: 40000,      // one cell of a body holds at most this many characters (Sheets allows 50,000)
  SHARD_MAX: 45000,       // a shard text longer than this turns its biggest names into "scan the Log" ('*')
  ZONE_MAX: 40000,        // the block ranges (Tx_Id) are kept under this many characters by making the blocks bigger
  BATCH_CHARS: 2500000,   // characters per batchUpdate when a summary is written
  LOCK_MS: 3000,
  FEW: 20,                // up to this many serials, a call that wants all their rows asks the index; more is a scan
  TABS: { audit: 'Log_Checkpoint', index: 'Log_Index' },
  META_ROWS: 5,           // the header row and rows 2 to 5: covers, check, shape, extra; the body is from row 6

  // --- small pure helpers ----------------------------------------------------------------------------------------

  hash32_: function (s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  },

  // A 53-bit hash of a text, in base 36 (cyrb53). For the fingerprint only; not a secret and not for anything about a person.
  hash53_: function (s) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  },

  // Ascending row numbers as text: the first, then the steps between, in base 36.
  rowsEncode_: function (rows) {
    var prev = 0, out = [];
    rows.forEach(function (r) { out.push((r - prev).toString(36)); prev = r; });
    return out.join(',');
  },

  rowsDecode_: function (text) {
    if (!text) return [];
    var prev = 0;
    return String(text).split(',').map(function (x) { prev += parseInt(x, 36); return prev; });
  },

  // A name the index can hold: a text with no tab or line break (those separate the parts of a shard). Any other name is looked up by scan.
  keyOk_: function (v) { return typeof v === 'string' && v !== '' && v.indexOf('\t') < 0 && v.indexOf('\n') < 0; },

  // JSON that is plain ASCII, so a cell never splits a character in two.
  json_: function (obj) {
    return JSON.stringify(obj).replace(/[\u007f-\uffff]/g, function (c) { return '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4); });
  },

  chunks_: function (text) {
    var out = [];
    for (var at = 0; at < text.length; at += LogIndex.CELL_CHARS) out.push(text.slice(at, at + LogIndex.CELL_CHARS));
    return out.length ? out : [''];
  },

  // The Log rows a fingerprint looks at: row 2, row N and six rows between them, and the row before N.
  probeRows_: function (n) {
    if (n < 2) return [];
    var set = {};
    set[2] = true; set[n] = true; set[Math.max(2, n - 1)] = true;
    for (var i = 1; i <= 6; i++) set[2 + Math.floor((n - 2) * i / 7)] = true;
    return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
  },

  // The Log's rows as text for a fingerprint: every column of each, with its row number.
  fingerprintOf_: function (rows) {
    var cols = Schema.tabs.Log.map(Schema.key);
    return LogIndex.hash53_(rows.map(function (r) {
      return r._row + '\u0001' + cols.map(function (k) { return r[k]; }).join('\u0001');
    }).join('\u0002'));
  },

  // A shard is its generation (a word that tells a shard of this index from one an interrupted rewrite left), then one line a name:
  // key, a tab, the rows in rowsEncode_ form or "*" (too many to keep here: scan).
  shardGen_: function (text) {
    var s = String(text == null ? '' : text), at = s.indexOf('\n');
    return at < 0 ? s : s.slice(0, at);
  },

  shardParse_: function (text) {
    var lines = String(text).split('\n'), map = {};
    for (var i = 1; i < lines.length; i++) {
      var t = lines[i].indexOf('\t');
      if (t > 0) map[lines[i].slice(0, t)] = lines[i].slice(t + 1);
    }
    return map;
  },

  shardFormat_: function (gen, map) {
    var out = [gen];
    Object.keys(map).forEach(function (k) { out.push(k + '\t' + map[k]); });
    return out.join('\n');
  },

  // The rows text of one key in a shard text: '' when the shard has no such key, otherwise what follows the key's tab.
  shardFind_: function (text, key) {
    var needle = '\n' + key + '\t', at = text.indexOf(needle);
    if (at < 0) return '';
    var from = at + needle.length, to = text.indexOf('\n', from);
    return text.slice(from, to < 0 ? text.length : to);
  },

  // Adds new rows to a shard's map: for each key, the rows already there up to `covers` (rows past it were left by a write that did not
  // finish and are added again), then the new ones. Then, while the shard is too long, its biggest keys become "*".
  shardMerge_: function (map, add, covers, gen) {
    Object.keys(add).forEach(function (k) {
      if (map[k] === '*') return;
      var rows = map[k] ? LogIndex.rowsDecode_(map[k]) : [];
      while (rows.length && rows[rows.length - 1] > covers) rows.pop();
      map[k] = LogIndex.rowsEncode_(rows.concat(add[k]));
    });
    var text = LogIndex.shardFormat_(gen, map);
    if (text.length <= LogIndex.SHARD_MAX) return text;
    var keys = Object.keys(map).sort(function (a, b) { return map[b].length - map[a].length; });
    for (var i = 0; i < keys.length && text.length > LogIndex.SHARD_MAX; i++) {
      if (map[keys[i]] === '*') continue;
      map[keys[i]] = '*';
      text = LogIndex.shardFormat_(gen, map);
    }
    return text;
  },

  // --- the Tx_Id blocks ------------------------------------------------------------------------------------------
  // Store.tx makes every Tx_Id, as REGULAR_TX_ describes it: the time it was made, so a transaction's rows are in the few blocks whose range
  // holds its id (rows are written in time order, a late row of an older transaction apart). Log rows 2 to 1 + B are block 0, the next B
  // block 1, and so on; a block keeps its lowest and highest regular Tx_Id. Any other id (a hand-made row, an older version's) is kept in the
  // shards by name, like a serial. Text form: B, then one `low~high` a block (`~` alone for a block with no id), `|` between.

  REGULAR_TX_: /^tx-\d{14}-[0-9a-f]{4}$/,

  zoneFold_: function (blocks, B, from, txIds) {
    for (var j = 0; j < txIds.length; j++) {
      var t = txIds[j];
      if (!LogIndex.REGULAR_TX_.test(t)) continue;
      var i = Math.floor((from + j - 2) / B), b = blocks[i];
      if (!b) b = blocks[i] = [null, null];
      if (b[0] === null || t < b[0]) b[0] = t;
      if (b[1] === null || t > b[1]) b[1] = t;
    }
    return blocks;
  },

  zoneFormat_: function (B, blocks, count) {
    var out = [];
    for (var i = 0; i < count; i++) {
      var b = blocks[i] || [null, null];
      out.push(b[0] === null ? '~' : b[0] + '~' + b[1]);
    }
    return String(B) + (out.length ? '|' + out.join('|') : '');
  },

  zoneParse_: function (text) {
    var parts = String(text).split('|'), B = Number(parts[0]);
    if (!(B >= 1) || B % 1 !== 0) return null;
    return { B: B, blocks: parts.slice(1).map(function (p) {
      var at = p.indexOf('~');
      return at <= 0 ? [null, null] : [p.slice(0, at), p.slice(at + 1)];
    }) };
  },

  // The same blocks twice as big: two neighbours become one.
  zoneCoarsen_: function (z) {
    var out = [];
    for (var i = 0; i < z.blocks.length; i += 2) {
      var a = z.blocks[i] || [null, null], b = z.blocks[i + 1] || [null, null];
      if (a[0] === null) out.push(b);
      else if (b[0] === null) out.push(a);
      else out.push([a[0] < b[0] ? a[0] : b[0], a[1] > b[1] ? a[1] : b[1]]);
    }
    return { B: z.B * 2, blocks: out };
  },

  // What built a summary: a hash of the code that decides what the summary holds, worked out from that code itself, so nobody has to
  // remember to change a number. A deploy (or a rollback) that changes the fold of Audit's look-back, or the way the index is laid out,
  // changes this text, and a summary written by the other version is never read: it is not used and the job builds it again.
  // (Function.toString gives the source text in Apps Script's V8 as in node. A change that only moves a space also makes a new
  // version, which costs one rebuild and is never wrong.)
  versionOf_: function (which) {
    var parts;
    if (which === 'audit') {
      parts = [Audit.foldNew_, Audit.foldRow_, Audit.foldColumns_, JSON.stringify(Audit.LOG_COLS), JSON.stringify(Actions.COPY_FIELD)];
    } else {
      parts = [LogIndex.hash32_, LogIndex.rowsEncode_, LogIndex.rowsDecode_, LogIndex.keyOk_, LogIndex.shardGen_, LogIndex.shardParse_,
        LogIndex.shardFormat_, LogIndex.shardMerge_, LogIndex.zoneFold_, LogIndex.zoneFormat_, LogIndex.zoneParse_, LogIndex.zoneCoarsen_,
        LogIndex.shapeFor_, LogIndex.REGULAR_TX_.source, LogIndex.SHARD_MAX, LogIndex.ZONE_MAX];
    }
    return LogIndex.hash53_(parts.map(String).join('\u0001'));
  },

  // The shape text a summary is written with: its generation and size, then its version.
  shapeText_: function (which, gen, size) { return gen + ';' + size + ';' + LogIndex.versionOf_(which); },

  // --- reading a summary's header, and whether it can be used -----------------------------------------------------

  // How the summaries stand for this execution: { on, audit, index, kicked }.
  memo_: function () {
    if (!Store.memo_) return null;
    return (Store.cp_ = Store.cp_ || {});
  },

  // Is the Log long enough to be worth a summary (and are they not switched off)?
  on_: function () {
    if (LogIndex.MIN_ROWS === Infinity) return false;
    var memo = LogIndex.memo_();
    if (memo && 'on' in memo) return memo.on;
    var on = Store.logCount() >= LogIndex.MIN_ROWS;
    if (memo) memo.on = on;
    return on;
  },

  mark_: function () { return LogSize.mark_(); },

  fingerprintAt_: function (n) {
    return n < 2 ? '' : LogIndex.fingerprintOf_(Store.readLogRows(LogIndex.probeRows_(n)));
  },

  // The header of a summary tab, read now, or null when the tab is not there, is not as the tool made it, holds no header, covers rows past
  // the Log's end or has a fingerprint that is no longer the Log's: it is not used then.
  readMeta_: function (tab) {
    var sh = Store.book().getSheetByName(tab);
    if (!sh || sh.getLastRow() < LogIndex.META_ROWS) return null;
    var head = sh.getRange(1, 1, LogIndex.META_ROWS, 2).getValues();
    if (Schema.headerOf(head).join('|') !== Schema.tabs[tab].join('|') || String(head[1][0]) !== 'covers') return null;
    var covers = Number(head[1][1]);
    if (!(covers >= 1) || covers % 1 !== 0 || covers > Store.sheet('Log').getLastRow()) return null;
    var check = String(head[2][1] == null ? '' : head[2][1]);
    var shape = String(head[3][1] == null ? '' : head[3][1]);
    if (shape.split(';')[2] !== LogIndex.versionOf_(tab === LogIndex.TABS.audit ? 'audit' : 'index')) return null; // built by other code than this
    if (covers >= 2 && LogIndex.fingerprintAt_(covers) !== check) return null;
    return { tab: tab, covers: covers, check: check, shape: shape, extra: String(head[4][1] == null ? '' : head[4][1]), rows: sh.getLastRow() };
  },

  // The usable header of 'audit' or 'index' (Store.cp_ keeps it for the execution), or null. A call that finds none asks the job to build one.
  meta_: function (which) {
    if (!LogIndex.on_()) return null;
    var memo = LogIndex.memo_();
    if (memo && which in memo) return memo[which];
    var m = LogIndex.readMeta_(LogIndex.TABS[which]);
    if (memo) memo[which] = m;
    if (!m) LogIndex.wanted_();
    return m;
  },

  // A call met a missing or unusable summary on a Log long enough to need one: start the building job, once per execution, and never from
  // inside the lock (a second lock in the same execution would wait out its whole timeout).
  wanted_: function () {
    var memo = LogIndex.memo_();
    if (memo && memo.kicked) return;
    if (memo) memo.kicked = true;
    LogIndex.kick();
  },

  // --- asking the index ------------------------------------------------------------------------------------------

  readShards_: function (sh, ids, S) {
    var out = {};
    if (ids.length <= 16) {
      ids.forEach(function (i) { out[i] = String(sh.getRange(LogIndex.META_ROWS + 1 + i, 2, 1, 1).getValues()[0][0]); });
      return out;
    }
    var all = sh.getRange(LogIndex.META_ROWS + 1, 2, S, 1).getValues();
    ids.forEach(function (i) { out[i] = String(all[i][0]); });
    return out;
  },

  // The rows (ascending, from `first` to the covered end) that name any of these serials or persons, or null when the index cannot say
  // (a shard that is not of this generation, or a name too common to keep).
  keyRows_: function (m, key, want, first) {
    var shape = m.shape.split(';'), gen = shape[0], S = Number(shape[1]);
    if (!gen || !(S >= 1) || m.rows < LogIndex.META_ROWS + S) return null;
    var prefix = key === 'serial' ? 's:' : key === 'person' ? 'p:' : 't:', byShard = {};
    want.forEach(function (v) { var k = prefix + v, i = LogIndex.hash32_(k) % S; (byShard[i] = byShard[i] || []).push(k); });
    var ids = Object.keys(byShard).map(Number);
    var texts = LogIndex.readShards_(Store.book().getSheetByName(m.tab), ids, S);
    var rows = [];
    for (var j = 0; j < ids.length; j++) {
      var text = texts[ids[j]];
      if (LogIndex.shardGen_(text) !== gen) return null;
      var keys = byShard[ids[j]];
      for (var q = 0; q < keys.length; q++) {
        var enc = LogIndex.shardFind_(text, keys[q]);
        if (enc === '*') return null;
        LogIndex.rowsDecode_(enc).forEach(function (r) { if (r >= first && r <= m.covers) rows.push(r); });
      }
    }
    return LogIndex.sortedUnique_(rows);
  },

  sortedUnique_: function (rows) {
    rows.sort(function (a, b) { return a - b; });
    return rows.filter(function (r, i) { return i === 0 || r !== rows[i - 1]; });
  },

  // The rows (ascending, from `first` to the covered end) of these transactions: the blocks whose Tx_Id range holds one are read (one column),
  // nothing else. null when the blocks cannot say or half the Log would be read anyway.
  txRows_: function (m, want, first) {
    var z = LogIndex.zoneParse_(m.extra), N = m.covers;
    if (!z || z.blocks.length !== Math.ceil((N - 1) / z.B)) return null;
    var ranges = [], total = 0;
    z.blocks.forEach(function (b, i) {
      var a = 2 + i * z.B, e = Math.min(N, 1 + (i + 1) * z.B);
      if (e < first || b[0] === null) return;
      if (!want.some(function (t) { return t >= b[0] && t <= b[1]; })) return;
      a = Math.max(a, first);
      var last = ranges[ranges.length - 1];
      if (last && last.to === a - 1) last.to = e; else ranges.push({ from: a, to: e });
      total += e - a + 1;
    });
    if (total > (N - 1) / 2 && N > 2 * z.B) return null;
    var is = {}, out = [];
    want.forEach(function (t) { is[t] = true; });
    ranges.forEach(function (r) {
      var c = Store.readLogColumns(['txId'], r.from, r.to);
      for (var i = 0; i < c.rows; i++) if (is[c.cols.txId[i]] === true) out.push(c.first + i);
    });
    return out;
  },

  // The sheet rows (ascending) whose Log column `key` ('serial', 'person' or 'txId') is one of `values`, from sheet row `from` on: what
  // Store.findLogRows([key], row has one of them, from) answers. With a usable index it reads the index's rows and one column of the Log past
  // the index's end; with none it is that scan.
  rowsOf: function (key, values, from) {
    var want = [], is = {};
    (values || []).forEach(function (v) { v = String(v == null ? '' : v); if (is[v] !== true) { is[v] = true; want.push(v); } });
    if (!want.length) return [];
    var first = Math.max(2, from || 2);
    function scan(fromRow) { return Store.findLogRows([key], function (o) { return is[o[key]] === true; }, fromRow); }
    var m = want.every(LogIndex.keyOk_) && LogIndex.meta_('index');
    if (!m) return scan(first);
    var have;
    if (key === 'txId') { // an id Store.tx made is looked up in the blocks, any other by name
      var regular = want.filter(function (t) { return LogIndex.REGULAR_TX_.test(t); }), other = want.filter(function (t) { return !LogIndex.REGULAR_TX_.test(t); });
      var a = regular.length ? LogIndex.txRows_(m, regular, first) : [], b = other.length ? LogIndex.keyRows_(m, key, other, first) : [];
      have = a && b ? LogIndex.sortedUnique_(a.concat(b)) : null;
    } else have = LogIndex.keyRows_(m, key, want, first);
    if (!have) return scan(first);
    if (m.covers < Store.sheet('Log').getLastRow()) have = have.concat(scan(Math.max(first, m.covers + 1)));
    return have;
  },

  // --- Audit's look-back -----------------------------------------------------------------------------------------

  // The checkpoint's folded state and the row it covers, or null (no usable checkpoint: Audit folds the whole Log). The text is kept for
  // the execution; every caller gets a state of its own to fold into.
  auditBase: function () {
    var m = LogIndex.meta_('audit');
    if (!m) return null;
    var memo = LogIndex.memo_(), text = memo && memo.auditText && memo.auditText.covers === m.covers ? memo.auditText.text : null;
    if (text === null) {
      text = LogIndex.readBody_(m);
      if (text === null) return null;
      if (memo) memo.auditText = { covers: m.covers, text: text };
    }
    var state = null;
    try { state = JSON.parse(text); } catch (e) { state = null; }
    return state && typeof state === 'object' && state.lastDone && state.notesTexts ? { state: state, covers: m.covers, shape: m.shape } : null;
  },

  // The body of the checkpoint as one text: its chunks in order, each of the generation the header names; null if any is not.
  readBody_: function (m) {
    var shape = m.shape.split(';'), gen = shape[0], C = Number(shape[1]);
    if (!gen || !(C >= 1) || m.rows < LogIndex.META_ROWS + C) return null;
    var vals = Store.book().getSheetByName(m.tab).getRange(LogIndex.META_ROWS + 1, 2, C, 1).getValues(), parts = [];
    for (var i = 0; i < C; i++) {
      var t = String(vals[i][0]);
      if (t.indexOf(gen + '|') !== 0) return null;
      parts.push(t.slice(gen.length + 1));
    }
    return parts.join('');
  },

  // After Audit folded the Log's rows past the checkpoint (or all of them): save the new state when it is worth it (no checkpoint yet, or
  // SAVE_TAIL rows or more past it), without ever failing the call or waiting for the lock.
  offerAudit: function (state, last, base, tailRows, mark) {
    if (!LogIndex.on_() || Store.lockDepth_ > 0) return false;
    if (base && tailRows < LogIndex.SAVE_TAIL) return false;
    try {
      return LogIndex.saveAudit_(state, last, mark, !base);
    } catch (e) {
      console.log('[warn] the Log checkpoint was not saved: ' + Core.scrub(e && e.message));
      return false;
    }
  },

  // Writes the state as the checkpoint covering rows up to N, inside the lock, if no trim ran since `mark` and no checkpoint at least as
  // new is there (`force`: whatever is there could not be read, so it is replaced). Reads nothing but the headers there.
  saveAudit_: function (state, N, mark, force) {
    if (N < 2) return false;
    var parts = LogIndex.chunks_(LogIndex.json_(state)), tab = LogIndex.TABS.audit;
    return LogIndex.underLock_(function () {
      if (LogIndex.mark_() !== mark || Store.sheet('Log').getLastRow() < N) return false;
      LogIndex.tabFor_(tab);
      var cur = LogIndex.readMeta_(tab);
      if (cur && cur.covers >= N && !force) return false;
      var gen = Utilities.getUuid().slice(0, 8);
      LogIndex.writeAll_(tab, N, LogIndex.fingerprintAt_(N), LogIndex.shapeText_('audit', gen, parts.length), '', parts.map(function (p) { return ['state', gen + '|' + p]; }));
      return true;
    }) === true;
  },

  // One job chunk for the checkpoint: fold up to `maxRows` more rows into it and save. { done, covers, retry }
  advanceAudit_: function (maxRows) {
    var tab = LogIndex.TABS.audit, mark = LogIndex.mark_(), logLast = Store.sheet('Log').getLastRow();
    var m = LogIndex.readMeta_(tab), base = null;
    if (m) {
      var text = LogIndex.readBody_(m);
      try { base = text === null ? null : JSON.parse(text); } catch (e) { base = null; }
      if (!base || !base.lastDone || !base.notesTexts) base = null;
    }
    var from = base ? m.covers + 1 : 2;
    if (from > logLast) return { done: true, covers: base ? m.covers : 1 };
    var state = base || Audit.foldNew_();
    var c = Store.readLogColumns(Audit.LOG_COLS, from, Math.min(logLast, from + maxRows - 1));
    Audit.foldColumns_(state, c);
    var N = c.first + c.rows - 1;
    var saved = LogIndex.saveAudit_(state, N, mark, !base);
    return { done: saved && N >= logLast, covers: saved ? N : (base ? m.covers : 1), retry: !saved };
  },

  // --- the index: building it a chunk at a time --------------------------------------------------------------------

  // How many shards and how big a block for a Log of this many rows: about 4 characters a row for each of two names, shards of about 7,000.
  shapeFor_: function (rows) {
    var chars = rows * 2 * 4 * 1.5, S = 64;
    while (S < 4096 && chars / S > 7000) S *= 2;
    return { S: S, B: Math.max(1000, Math.ceil(rows * 1.5 / 400)) };
  },

  // The index emptied, for rows 2.. to be added by advanceIndex_: S shards of a new generation and no Tx_Id blocks.
  resetIndex_: function (rows, mark) {
    var tab = LogIndex.TABS.index, sh = LogIndex.shapeFor_(rows);
    return LogIndex.underLock_(function () {
      if (LogIndex.mark_() !== mark) return false;
      LogIndex.tabFor_(tab);
      var gen = Utilities.getUuid().slice(0, 8), body = [];
      for (var i = 0; i < sh.S; i++) body.push(['shard', gen]);
      LogIndex.writeAll_(tab, 1, '', LogIndex.shapeText_('index', gen, sh.S), LogIndex.zoneFormat_(sh.B, [], 0), body);
      return true;
    }) === true;
  },

  // One job chunk for the index: add up to `maxRows` more Log rows to it. Everything is read before the lock; inside it the header is
  // checked to be what it was and no trim to have run, and the changed shards and then the header are written.
  advanceIndex_: function (maxRows) {
    var tab = LogIndex.TABS.index, mark = LogIndex.mark_(), logLast = Store.sheet('Log').getLastRow();
    var m = LogIndex.readMeta_(tab), shape = m ? m.shape.split(';') : [], S = Number(shape[1]), gen = shape[0];
    var z = m ? LogIndex.zoneParse_(m.extra) : null;
    if (!m || !gen || !(S >= 1) || m.rows < LogIndex.META_ROWS + S || !z || z.blocks.length !== Math.ceil((m.covers - 1) / z.B) ||
        logLast * 2 * 4 / S > 25000) { // not there, not whole, or a Log that has outgrown its shards: begin again, bigger
      if (logLast < 2) return { done: true, covers: 1 };
      return { done: false, covers: 1, retry: !LogIndex.resetIndex_(logLast, mark) };
    }
    var N0 = m.covers;
    if (N0 >= logLast) return { done: true, covers: N0 };
    var N1 = Math.min(logLast, N0 + maxRows);
    var data = Store.readLogColumns(['serial', 'person'], N0 + 1, N1);
    var zFrom = 2 + Math.floor((N0 - 1) / z.B) * z.B; // the block N0 ends in is read again, from its first row
    var tx = Store.readLogColumns(['txId'], zFrom, N1);
    var add = {}, perShard = {};
    function note(k, row) {
      (add[k] = add[k] || []).push(row);
      perShard[LogIndex.hash32_(k) % S] = true;
    }
    for (var i = 0; i < data.rows; i++) {
      var s = data.cols.serial[i], p = data.cols.person[i];
      if (LogIndex.keyOk_(s)) note('s:' + s, data.first + i);
      if (LogIndex.keyOk_(p)) note('p:' + p, data.first + i);
    }
    for (var q = 0; q < tx.rows; q++) { // an id Store.tx did not make is kept by name, in the rows past what the index covered
      var t = tx.cols.txId[q], row = tx.first + q;
      if (row > N0 && LogIndex.keyOk_(t) && !LogIndex.REGULAR_TX_.test(t)) note('t:' + t, row);
    }
    var ids = Object.keys(perShard).map(Number), texts = LogIndex.readShards_(Store.book().getSheetByName(tab), ids, S);
    var perKey = {};
    Object.keys(add).forEach(function (k) { (perKey[LogIndex.hash32_(k) % S] = perKey[LogIndex.hash32_(k) % S] || {})[k] = add[k]; });
    var updates = [];
    for (var j = 0; j < ids.length; j++) {
      if (LogIndex.shardGen_(texts[ids[j]]) !== gen) return { done: false, covers: 1, retry: !LogIndex.resetIndex_(logLast, mark) };
      updates.push({ row: LogIndex.META_ROWS + 1 + ids[j], value: LogIndex.shardMerge_(LogIndex.shardParse_(texts[ids[j]]), perKey[ids[j]], N0, gen) });
    }
    var zone = { B: z.B, blocks: z.blocks.slice(0, Math.floor((N0 - 1) / z.B)) };
    LogIndex.zoneFold_(zone.blocks, zone.B, zFrom, tx.cols.txId);
    var zoneText = LogIndex.zoneFormat_(zone.B, zone.blocks, Math.ceil((N1 - 1) / zone.B));
    while (zoneText.length > LogIndex.ZONE_MAX) {
      zone = LogIndex.zoneCoarsen_(zone);
      zoneText = LogIndex.zoneFormat_(zone.B, zone.blocks, Math.ceil((N1 - 1) / zone.B));
    }
    var res = LogIndex.underLock_(function () {
      if (LogIndex.mark_() !== mark) return false;
      var cur = LogIndex.readMeta_(tab);
      if (!cur || cur.covers !== N0 || cur.shape !== m.shape) return false;
      LogIndex.patch_(tab, updates, N1, LogIndex.fingerprintAt_(N1), zoneText);
      return true;
    });
    return { done: res === true && N1 >= logLast, covers: res === true ? N1 : N0, retry: res !== true };
  },

  // --- writing a summary -----------------------------------------------------------------------------------------

  // The summary's tab, made (as setupSheet makes every tab) when a Sheet from before it has none.
  tabFor_: function (tab) {
    var book = Store.book(), sh = book.getSheetByName(tab), header = Schema.tabs[tab];
    if (!sh) {
      sh = book.insertSheet(tab);
      sh.getRange(1, 1, 1, header.length).setValues([header]);
      sh.setFrozenRows(1);
      Store.fitColumns_(sh, header.length);
      Store.hardLock(sh);
    }
    return sh;
  },

  // Runs fn inside the script lock without Store.withLock's forgetting of what the call has read (a call that saves a summary at its end
  // keeps its reads). false when the lock is busy for LOCK_MS: a summary is never worth making anyone wait. Inside a lock already held: fn.
  underLock_: function (fn) {
    if (Store.lockDepth_ > 0) return fn();
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(LogIndex.LOCK_MS)) return false;
    Store.lockDepth_++;
    try { return fn(); } finally { Store.lockDepth_--; lock.releaseLock(); }
  },

  // Replaces the tab's whole content: the four header rows (as "covers nothing yet"), then the body rows [part, text]; the header's covers
  // and check are set last, so a write that stops half way is a summary that covers nothing. Rows already there are written over, the
  // rest appended, and what is left over below deleted (never all the rows under the frozen one).
  writeAll_: function (tab, covers, check, shape, extra, body) {
    var sh = LogIndex.tabFor_(tab), last = Math.max(1, sh.getLastRow());
    var rows = [['covers', '1'], ['check', ''], ['shape', shape], ['extra', extra]].concat(body), total = rows.length + 1, i = 0, first = true;
    while (i < rows.length) {
      var change = { updates: [], appends: [] }, chars = 0;
      while (i < rows.length && (chars === 0 || chars + rows[i][1].length <= LogIndex.BATCH_CHARS)) {
        var rec = { part: rows[i][0], value: rows[i][1] };
        if (i + 2 <= last) change.updates.push({ tab: tab, row: i + 2, record: rec }); else change.appends.push({ tab: tab, record: rec });
        chars += rows[i][1].length; i++;
      }
      if (first && total < last) change.deleteRanges = [{ tab: tab, from: total + 1, to: last }];
      first = false;
      Store.commit(change);
    }
    Store.commit({ updates: [{ tab: tab, row: 2, record: { part: 'covers', value: String(covers) } }, { tab: tab, row: 3, record: { part: 'check', value: check } }] });
  },

  // Changes some body rows in place ([{ row, value }], their Part 'shard'), then the header: covers, check, extra.
  patch_: function (tab, updates, covers, check, extra) {
    var i = 0;
    while (i < updates.length) {
      var change = { updates: [] }, chars = 0;
      while (i < updates.length && (chars === 0 || chars + updates[i].value.length <= LogIndex.BATCH_CHARS)) {
        change.updates.push({ tab: tab, row: updates[i].row, record: { part: 'shard', value: updates[i].value } });
        chars += updates[i].value.length; i++;
      }
      Store.commit(change);
    }
    Store.commit({ updates: [
      { tab: tab, row: 2, record: { part: 'covers', value: String(covers) } },
      { tab: tab, row: 3, record: { part: 'check', value: check } },
      { tab: tab, row: 5, record: { part: 'extra', value: extra } }
    ] });
  },

  // For Remove old Log rows: the changes that empty both summaries (header back to "covers nothing", body rows deleted), to go in the same
  // commit as the Log's deleted rows. Nothing for a tab that is not there.
  clearChanges: function () {
    var out = { updates: [], deleteRanges: [] };
    Object.keys(LogIndex.TABS).forEach(function (which) {
      var tab = LogIndex.TABS[which], sh = Store.book().getSheetByName(tab);
      if (!sh || sh.getLastRow() < LogIndex.META_ROWS) return;
      out.updates.push({ tab: tab, row: 2, record: { part: 'covers', value: '1' } }, { tab: tab, row: 3, record: { part: 'check', value: '' } },
        { tab: tab, row: 4, record: { part: 'shape', value: '' } }, { tab: tab, row: 5, record: { part: 'extra', value: '' } });
      if (sh.getLastRow() > LogIndex.META_ROWS) out.deleteRanges.push({ tab: tab, from: LogIndex.META_ROWS + 1, to: sh.getLastRow() });
    });
    return out;
  },

  // --- the job ---------------------------------------------------------------------------------------------------

  // Is each summary as far as the Log?
  current_: function () {
    var last = Store.sheet('Log').getLastRow();
    return Object.keys(LogIndex.TABS).every(function (w) { var m = LogIndex.readMeta_(LogIndex.TABS[w]); return !!m && m.covers >= last; });
  },

  // Start the job that brings both summaries up to the Log's end (the nightly run does, and so does a call that found one missing, and
  // Remove old Log rows). Never fails its caller; nothing when the Log is short, the summaries are current or the job is already going.
  kick: function () {
    try {
      if (!LogIndex.on_() || Store.lockDepth_ > 0 || LogIndex.current_()) return false;
      Jobs.start('log-index', {});
      return true;
    } catch (e) {
      if (!(e && e.alreadyRunning)) console.log('[warn] the Log summaries job was not started: ' + Core.scrub(e && e.message));
      return false;
    }
  },

  // A job chunk (Jobs.handler): up to CHUNK_ROWS more rows into each summary.
  chunk: function (state) {
    var a = LogIndex.advanceAudit_(LogIndex.CHUNK_ROWS), i = LogIndex.advanceIndex_(LogIndex.CHUNK_ROWS);
    state.cursor = { audit: a.covers, index: i.covers };
    state.done = !!(a.done && i.done);
    if (a.retry || i.retry) state.pause = true; // the lock was busy or a trim ran meanwhile: the next run goes on
    return state;
  }
};
