// Fakes of the Apps Script services the app uses, for node tests and the local
// preview (the LLL pattern). Only what the app calls is faked; a missing method
// fails loudly, which is how we learn the app started using something new.
//
// Every console line and every error message that passes through here is kept
// in `captured`, so app/test/run.js can check that none of it names a person.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const APP_DIR = path.join(__dirname, '..', 'apps-script');
const captured = { lines: [], errors: [], warnings: [] };
// The fake refuses what the real Google refuses (see "Limits the fake enforces" in app/README.md): a delete that would leave a tab with no
// row under its frozen header, a range outside the sheet's grid or with no rows, a cell over 50,000 characters, a Script Property over 9 KB, a
// cache key over 250 bytes or value over 100 KB, more than 20 triggers. Each throws Google's own message. One thing is only a warning, kept in
// captured.warnings: a Sheets API call that comes while a SpreadsheetApp write is not yet flushed (app/test/the-fake-google-sheets-refuses-what-google-refuses.test.js).
function flushWarning(kind, pending) { captured.warnings.push(kind + ' while SpreadsheetApp writes are not flushed (' + pending + ')'); }

// --- Spreadsheet --------------------------------------------------------

class FakeProtection {
  constructor(book) {
    this.book = book;
    this.description = '';
    this.warningOnly = true; // the risky default the app must turn off
    this.editors = [book.owner].concat(book.sharedWith);
    this.domainEdit = true;
  }
  setDescription(d) { this.description = d; return this; }
  setWarningOnly(w) { this.warningOnly = w; return this; }
  isWarningOnly() { return this.warningOnly; }
  getEditors() { return this.editors.map((e) => ({ getEmail: () => e })); }
  removeEditors(emails) {
    // The owner can never be removed (Google behaves this way too).
    this.editors = this.editors.filter((e) => e === this.book.owner || !emails.includes(e));
    return this;
  }
  canDomainEdit() { return this.domainEdit; }
  setDomainEdit(v) { this.domainEdit = v; return this; }
}

class FakeSheet {
  constructor(book, name, id) {
    this.book = book; this.name = name; this.id = id; this.rows = []; this.protections = []; this.frozen = 0;
    // What the app read from this tab, for the tests that count reads: calls of getDataRange().getValues()
    // (the whole tab), calls of getRange().getValues() (a window), and the cells those returned.
    this.reads = { whole: 0, ranges: 0, cells: 0 };
  }
  getName() { return this.name; }
  getSheetId() { return this.id; }
  getLastRow() { this.book.pending = ''; return this.rows.length; }
  // The grid Google counts against the 20 million cells: a new tab is 1000 x 26 until
  // columns are deleted; rows grow as rows are appended. maxRowsOverride lets a test
  // stand in for a very long Log without building it.
  gridRows() { this.grid = Math.max(this.grid || 1000, this.rows.length); return this.maxRowsOverride || this.grid; }
  getMaxRows() { return this.gridRows(); }
  getFrozenRows() { return this.frozen || 0; }
  getMaxColumns() { return this.maxCols === undefined ? 26 : this.maxCols; }
  deleteColumns(start, n) {
    if (n >= this.getMaxColumns()) throw new Error('fake Sheets: cannot delete every column');
    this.maxCols = this.getMaxColumns() - n;
    this.rows.forEach((r) => r.splice(start - 1, n));
  }
  insertColumnsAfter(after, n) { this.book.pending = 'insertColumnsAfter'; this.maxCols = this.getMaxColumns() + n; }
  width() { return this.rows.reduce((w, r) => Math.max(w, r.length), 0); }
  getDataRange() {
    const w = Math.max(1, this.width());
    const vals = this.rows.length ? this.rows.map((r) => Array.from({ length: w }, (_, i) => (r[i] === undefined ? '' : r[i]))) : [['']];
    const reads = this.reads;
    const bk = this.book; return { getValues: () => { bk.pending = ''; reads.whole += 1; reads.cells += vals.length * w; return vals.map((r) => r.slice()); } };
  }
  getRange(row, col, nr, nc) {
    const sheet = this;
    if (nr === undefined) nr = 1; if (nc === undefined) nc = 1;
    if (!(nr >= 1) || !(nc >= 1)) { throw new Error('The number of rows in the range must be at least 1.'); }
    if (row < 1 || col < 1 || row + nr - 1 > this.gridRows() || col + nc - 1 > this.getMaxColumns()) { throw new Error('The coordinates of the range are outside the dimensions of the sheet.'); }
    return {
      getValues() {
        sheet.book.pending = '';
        sheet.reads.ranges += 1; sheet.reads.cells += nr * nc;
        const out = [];
        for (let r = 0; r < nr; r++) {
          const src = sheet.rows[row - 1 + r] || [];
          out.push(Array.from({ length: nc }, (_, c) => (src[col - 1 + c] === undefined ? '' : src[col - 1 + c])));
        }
        return out;
      },
      setNumberFormat() { return this; }, // every fake cell is text already
      setValues(vals) {
        sheet.book.pending = 'setValues';
        vals.forEach((v, r) => {
          const target = sheet.rows[row - 1 + r] = sheet.rows[row - 1 + r] || [];
          v.forEach((x, c) => { target[col - 1 + c] = String(x); });
        });
        return this;
      }
    };
  }
  setName(n) { this.name = n; return this; }
  setFrozenRows(n) { this.frozen = n; return this; }
  protect() { const p = new FakeProtection(this.book); this.protections.push(p); return p; }
  getProtections() { return this.protections.slice(); }
}

class FakeBook {
  constructor(id, owner) {
    this.id = id; this.owner = owner; this.sharedWith = ['shared-editor@nssk12.org'];
    this.sheets = []; this.nextSheetId = 100; this.batchUpdates = 0; this.failNextBatch = false;
  }
  getId() { return this.id; }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  getSheets() { return this.sheets.slice(); }
  insertSheet(name) {
    if (this.getSheetByName(name)) throw new Error('A sheet with that name already exists.');
    const s = new FakeSheet(this, name, this.nextSheetId++);
    this.sheets.push(s);
    return s;
  }
  // Raw access for seeding and assertions: rows as arrays, header included.
  tab(name) { const s = this.getSheetByName(name); return s ? s.rows : null; }
}

// Sheets advanced service: batchUpdate validates every request, then applies
// all of them or none (the real API is atomic the same way).
function fakeSheetsService(books) {
  const cellText = (c) => {
    const v = c && c.userEnteredValue;
    if (!v) return '';
    if ('stringValue' in v) { if (String(v.stringValue).length > 50000) { throw new Error('Your input contains more than the maximum of 50000 characters in a single cell.'); } return String(v.stringValue); }
    throw new Error('fake Sheets: only stringValue cells are supported');
  };
  return {
    Spreadsheets: {
      Values: {
        // values.batchGet: the rows of each range, trailing empty cells and rows
        // left out as the real API leaves them. Counted so tests can see how many calls a view makes.
        batchGet(spreadsheetId, args) {
          const book = books[spreadsheetId];
          if (!book) throw new Error('fake Sheets: no spreadsheet ' + spreadsheetId);
          book.batchGets = (book.batchGets || 0) + 1;
          const ranges = (args && args.ranges) || [];
          if (book.pending) { flushWarning('Values.batchGet', book.pending); book.pending = ''; }
          if (ranges.length > 100) throw new Error('fake Sheets: too many ranges in one request');
          return {
            spreadsheetId,
            valueRanges: ranges.map((range) => {
              const m = /^'?([^'!]+)'?!([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
              if (!m) throw new Error('fake Sheets: cannot read range ' + range);
              const sheet = book.getSheetByName(m[1]);
              if (!sheet) throw new Error('fake Sheets: no sheet ' + m[1]);
              const col = (L) => L.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
              // The cells a values.batchGet range asks for, kept apart from the getRange reads (reads.cells): batchCells.
              sheet.reads.batchCells = (sheet.reads.batchCells || 0) + (Number(m[5]) - Number(m[3]) + 1) * (col(m[4]) - col(m[2]) + 1);
              const rows = [];
              for (let r = Number(m[3]); r <= Number(m[5]); r++) {
                const cells = (sheet.rows[r - 1] || []).slice(col(m[2]) - 1, col(m[4])).map((v) => (v === undefined ? '' : v));
                while (cells.length && cells[cells.length - 1] === '') cells.pop();
                rows.push(cells);
              }
              while (rows.length && !rows[rows.length - 1].length) rows.pop();
              return { range, majorDimension: 'ROWS', values: rows };
            })
          };
        }
      },
      batchUpdate(resource, spreadsheetId) {
        const book = books[spreadsheetId];
        if (!book) throw new Error('fake Sheets: no spreadsheet ' + spreadsheetId);
        book.batchUpdates += 1;
        book.requestsSent = (book.requestsSent || 0) + resource.requests.length; // requests inside the batches, for tests that count them
        if (book.failNextBatch) { book.failNextBatch = false; throw new Error('fake Sheets: injected failure'); }
        // The Sheets API's rate limit: the next n requests are refused with 429 and not applied (a test sets rateLimited).
        if (book.rateLimited > 0) {
          book.rateLimited -= 1;
          const e = new Error("API call to sheets.spreadsheets.batchUpdate failed with error: Quota exceeded for quota metric 'Write requests' and limit 'Write requests per minute per user'");
          e.details = { code: 429 };
          throw e;
        }
        if (book.pending) { flushWarning('Sheets.batchUpdate', book.pending); book.pending = ''; }
        const grids = new Map(book.sheets.map((x) => [x.id, x.gridRows()]));
        const staged = new Map(book.sheets.map((s) => [s.id, s.rows.map((r) => r.slice())]));
        for (let at = 0; at < resource.requests.length; at++) {
          const req = resource.requests[at];
          const kind = Object.keys(req)[0];
          const body = req[kind];
          if (kind === 'appendCells') {
            const rows = staged.get(body.sheetId);
            if (!rows) throw new Error('fake Sheets: no sheet id ' + body.sheetId);
            body.rows.forEach((r) => rows.push(r.values.map(cellText)));
            grids.set(body.sheetId, Math.max(grids.get(body.sheetId), rows.length));
          } else if (kind === 'updateCells') {
            const rows = staged.get(body.start.sheetId);
            if (!rows) throw new Error('fake Sheets: no sheet id ' + body.start.sheetId);
            if (body.start.rowIndex < 1) throw new Error('fake Sheets: refusing to overwrite the header row');
            body.rows.forEach((r, i) => {
              const target = rows[body.start.rowIndex + i] = rows[body.start.rowIndex + i] || [];
              r.values.forEach((c, j) => { target[(body.start.columnIndex || 0) + j] = cellText(c); });
            });
          } else if (kind === 'deleteDimension') {
            const rows = staged.get(body.range.sheetId);
            if (!rows) throw new Error('fake Sheets: no sheet id ' + body.range.sheetId);
            if (body.range.dimension !== 'ROWS') throw new Error('fake Sheets: only ROWS deletes are faked');
            if (body.range.startIndex < 1 || body.range.endIndex > rows.length) throw new Error('fake Sheets: delete out of range');
            { const sh = book.sheets.find((x) => x.id === body.range.sheetId), n = body.range.endIndex - body.range.startIndex;
              if (grids.get(sh.id) - n <= (sh.frozen || 0)) {
                const e = new Error('API call to sheets.spreadsheets.batchUpdate failed with error: Invalid requests[' + at + '].deleteDimension: Sorry, it is not possible to delete all non-frozen rows.');
                e.details = { code: 400 };
                throw e;
              }
              grids.set(sh.id, grids.get(sh.id) - n); }
            rows.splice(body.range.startIndex, body.range.endIndex - body.range.startIndex);
          } else if (kind === 'appendDimension' || kind === 'insertDimension') {
            // Grid rows only (no cell moves): rows added at the end of the grid, which a later delete in the same batch may use up.
            const id = kind === 'appendDimension' ? body.sheetId : body.range.sheetId, dim = kind === 'appendDimension' ? body.dimension : body.range.dimension;
            const n = kind === 'appendDimension' ? body.length : body.range.endIndex - body.range.startIndex;
            if (!staged.get(id)) throw new Error('fake Sheets: no sheet id ' + id);
            if (dim !== 'ROWS') throw new Error('fake Sheets: only ROWS are faked for ' + kind);
            if (kind === 'insertDimension' && body.range.startIndex < grids.get(id)) throw new Error('fake Sheets: insertDimension is faked at the end of the grid only');
            grids.set(id, grids.get(id) + n);
          } else {
            throw new Error('fake Sheets: request ' + kind + ' is not faked');
          }
        }
        book.sheets.forEach((s) => { s.rows = staged.get(s.id); s.grid = grids.get(s.id); });
        return { spreadsheetId, replies: resource.requests.map(() => ({})) };
      }
    }
  };
}

// --- HtmlService ----------------------------------------------------------

function htmlOutput(content) {
  const out = {
    content, title: '', meta: {}, xframeCalls: 0,
    getContent: () => out.content,
    setTitle: (t) => { out.title = t; return out; },
    getTitle: () => out.title,
    addMetaTag: (n, v) => { out.meta[n] = v; return out; },
    setXFrameOptionsMode: () => { out.xframeCalls += 1; return out; }
  };
  return out;
}

// Templates: printing scriptlets only (<?= escaped ?>, <?!= raw ?>).
function fakeHtmlService(getContext) {
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return {
    createHtmlOutput: (html) => htmlOutput(String(html || '')),
    // state.files stands in for HTML files that are not in apps-script/ (the test copy's FixtureData).
    createHtmlOutputFromFile(name) {
      const files = (getContext().__files__) || {};
      return htmlOutput(name in files ? files[name] : fs.readFileSync(path.join(APP_DIR, name + '.html'), 'utf8'));
    },
    createTemplateFromFile(name) {
      const src = fs.readFileSync(path.join(APP_DIR, name + '.html'), 'utf8');
      const t = {
        evaluate() {
          const vars = {};
          Object.keys(t).forEach((k) => { if (k !== 'evaluate') vars[k] = t[k]; });
          const scope = Object.assign({}, vars, { include: getContext().include });
          const html = src.replace(/<\?(!?=)?([\s\S]*?)\?>/g, (m, kind, expr) => {
            if (!kind) throw new Error('fake HtmlService: only printing scriptlets are faked');
            const v = vm.runInNewContext(expr, scope);
            return kind === '!=' ? String(v) : escapeHtml(v);
          });
          return htmlOutput(html);
        }
      };
      return t;
    }
  };
}

// --- the whole set ------------------------------------------------------

// state: { active, owner, props, now } — tests change these between calls.
function makeGas(opts) {
  opts = opts || {};
  const state = {
    active: opts.active || '',
    activeThrows: false,
    owner: opts.owner || 'gti-tool@nssk12.org',
    props: Object.assign({ SHEET_ID: 'fake-sheet', SERVICES: 'fake', TOKEN_KEY: 'test-token-key' }, opts.props || {}),
    lockHeld: false,
    triggers: [],
    mail: [],
    slept: [],
    nextTrigger: 1,
    echo: !!opts.echo
  };
  const books = {};
  const book = books[state.props.SHEET_ID] = new FakeBook(state.props.SHEET_ID, state.owner);
  // Drive: folders and files by id; the master record sits in a "Docs" folder.
  const iter = (list) => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const drive = state.drive = { files: {}, folders: {}, root: null, made: 0 };
  // Link sharing (review 2, M3). A new file or folder starts with state.driveDefaultAccess ('PRIVATE' unless a test sets the way a domain
  // that shares new files by link would: 'DOMAIN_WITH_LINK'); setSharing is what makes it private, and sharingSet says it was called.
  const sharingStart = (item) => { item.access = state.driveDefaultAccess || 'PRIVATE'; item.permission = 'NONE'; item.sharingSet = false; };
  const sharingSet = (item, access, permission) => { item.access = access; item.permission = permission; item.sharingSet = true; return item; };
  class FakeFolder {
    constructor(name, parent) { this.name = name; this.parent = parent; this.folders = []; this.id = 'folder-' + (++drive.made); drive.folders[this.id] = this; sharingStart(this); }
    setSharing(access, permission) { return sharingSet(this, access, permission); }
    getSharingAccess() { return this.access; }
    getSharingPermission() { return this.permission; }
    getParents() { return iter(this.parent ? [this.parent] : []); }
    // People a folder is shared with by name in Drive (a test sets sharedWith: { editors: [...], viewers: [...] }).
    getEditors() { return ((this.sharedWith || {}).editors || []).map((e) => ({ getEmail: () => e })); }
    getViewers() { return ((this.sharedWith || {}).viewers || []).map((e) => ({ getEmail: () => e })); }
    getName() { return this.name; }
    getId() { return this.id; }
    getUrl() { return 'https://drive.example/folders/' + this.id; }
    getFoldersByName(n) { return iter(this.folders.filter((f) => f.name === n)); }
    createFolder(n) { const f = new FakeFolder(n, this); this.folders.push(f); return f; }
    getFiles() { return iter(Object.values(drive.files).filter((f) => f.folder === this && !f.trashed)); }
    getFilesByName(n) { return iter(Object.values(drive.files).filter((f) => f.folder === this && !f.trashed && f.name === n)); }
    createFile(name, content, mime) { const f = new FakeFile('file-' + (++drive.made), name, this); f.content = String(content); f.mime = mime || 'text/plain'; return f; }
  }
  class FakeFile {
    constructor(id, name, folder) { this.id = id; this.name = name; this.folder = folder; this.trashed = false; this.updated = new Date(); drive.files[id] = this; sharingStart(this); }
    setSharing(access, permission) { return sharingSet(this, access, permission); }
    getSharingAccess() { return this.access; }
    getSharingPermission() { return this.permission; }
    getId() { return this.id; }
    getName() { return this.name; }
    getParents() { return iter(this.folder ? [this.folder] : []); }
    getSize() { return Buffer.byteLength(this.content || ''); }
    getLastUpdated() { return this.updated; }
    getMimeType() { return this.mime || 'application/vnd.google-apps.spreadsheet'; }
    getUrl() { return 'https://drive.example/' + this.id; }
    getBlob() { const c = this.content || ''; return { getDataAsString: () => c }; }
    makeCopy(name, folder) {
      const src = books[this.id];
      const id = 'copy-' + (++drive.made);
      const nb = books[id] = new FakeBook(id, state.owner);
      nb.name = name;
      if (src) src.sheets.forEach((s) => { const ns = nb.insertSheet(s.name); ns.rows = s.rows.map((r) => r.slice()); });
      return new FakeFile(id, name, folder || this.folder);
    }
    moveTo(folder) { this.folder = folder; return this; }
    setName(n) { this.name = String(n); return this; }
    setTrashed(t) { this.trashed = !!t; return this; }
    isTrashed() { return this.trashed; }
  }
  drive.root = new FakeFolder('My Drive', null);
  const docs = drive.root.createFolder('Docs');
  new FakeFile(state.props.SHEET_ID, 'Gansett Tech Inventory', docs);
  let context = null;

  const logLine = (...args) => {
    const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    captured.lines.push(line);
    if (state.echo) process.stdout.write(line + '\n');
  };

  const cacheStore = state.cache = {};
  const globals = {
    console: { log: logLine, info: logLine, warn: logLine, error: logLine },
    CacheService: {
      getScriptCache() {
        return {
          get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
          put: (k, v, s) => { if (String(k).length > 250) throw new Error('Argument too large: key'); if (Buffer.byteLength(String(v)) > 102400) throw new Error('Argument too large: value'); cacheStore[k] = String(v); },
          remove: (k) => { delete cacheStore[k]; }
        };
      }
    },
    SpreadsheetApp: {
      openById(id) { if (!books[id]) throw new Error('fake SpreadsheetApp: no spreadsheet ' + id); return books[id]; },
      // The spreadsheet a bound script belongs to: the master record's book.
      getActive() { return book; },
      create(name) {
        const id = 'created-' + (Object.keys(books).length + 1);
        books[id] = new FakeBook(id, state.owner);
        books[id].name = name;
        books[id].insertSheet('Sheet1');
        new FakeFile(id, name, drive.root);
        return books[id];
      },
      flush() { Object.values(books).forEach((b) => { b.pending = ''; }); },
      ProtectionType: { SHEET: 'SHEET', RANGE: 'RANGE' }
    },
    Sheets: fakeSheetsService(books),
    DriveApp: {
      getFileById(id) { const f = drive.files[id]; if (!f || f.trashed) throw new Error('fake DriveApp: no file ' + id); return f; },
      getRootFolder: () => drive.root,
      getFolderById(id) { const f = drive.folders[id]; if (!f) throw new Error('fake DriveApp: no folder ' + id); return f; },
      createFolder: (name) => drive.root.createFolder(name),
      Access: { ANYONE: 'ANYONE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', DOMAIN: 'DOMAIN', DOMAIN_WITH_LINK: 'DOMAIN_WITH_LINK', PRIVATE: 'PRIVATE' },
      Permission: { VIEW: 'VIEW', EDIT: 'EDIT', COMMENT: 'COMMENT', OWNER: 'OWNER', NONE: 'NONE' }
    },
    LockService: {
      // Exclusive: a second holder is refused, as two techs at once would be.
      getScriptLock() {
        let mine = false;
        return {
          tryLock() { if (state.lockHeld) return false; state.lockHeld = true; mine = true; return true; },
          releaseLock() { if (mine) { state.lockHeld = false; mine = false; } },
          hasLock() { return mine; }
        };
      }
    },
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: (k) => (k in state.props ? state.props[k] : null),
          setProperty(k, v) { if (Buffer.byteLength(String(v)) > 9216) throw new Error('Argument too large: value'); const was = state.props[k]; state.props[k] = String(v);
            if (Object.entries(state.props).reduce((n, e) => n + e[0].length + Buffer.byteLength(e[1]), 0) > 512000) { if (was === undefined) delete state.props[k]; else state.props[k] = was; throw new Error('Exceeded the storage quota for Script Properties (500 KB)'); }
            return this; },
          deleteProperty(k) { delete state.props[k]; return this; },
          getProperties: () => Object.assign({}, state.props)
        };
      }
    },
    MailApp: {
      sendEmail(o) { state.mail.push(o); },
      getRemainingDailyQuota: () => 100
    },
    Session: {
      getActiveUser() {
        if (state.activeThrows) throw new Error('fake Session: no user');
        return { getEmail: () => state.active };
      },
      getEffectiveUser: () => ({ getEmail: () => state.owner }),
      // The script's time zone, appsscript.json's "timeZone" (a test may set state.timeZone).
      getScriptTimeZone: () => state.timeZone || 'America/New_York'
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      // The pattern letters the app uses: yyyy MM dd HH mm ss (the day of a Date in a time zone).
      formatDate(date, timeZone, format) {
        const parts = {};
        new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
          .formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
        const table = { yyyy: parts.year, MM: parts.month, dd: parts.day, HH: parts.hour, mm: parts.minute, ss: parts.second };
        return String(format).replace(/yyyy|MM|dd|HH|mm|ss/g, (t) => table[t]);
      },
      // Never really waits; what was asked for is kept so a test can see it.
      sleep: (ms) => { state.slept.push(ms); },
      base64Encode: (text) => Buffer.from(String(text), 'utf8').toString('base64'),
      computeHmacSha256Signature(value, key) {
        const buf = crypto.createHmac('sha256', key).update(value).digest();
        return Array.from(buf, (b) => (b > 127 ? b - 256 : b)); // Apps Script gives signed bytes
      }
    },
    ScriptApp: {
      WeekDay: { SUNDAY: 'SUNDAY', MONDAY: 'MONDAY', SATURDAY: 'SATURDAY' },
      newTrigger(fn) {
        const t = { fn, after: null };
        const builder = {
          timeBased: () => builder,
          after: (ms) => { t.after = ms; return builder; },
          everyDays: (n) => { t.everyDays = n; return builder; },
          everyMinutes: (n) => { t.everyMinutes = n; return builder; },
          atHour: (h) => { t.atHour = h; return builder; },
          onWeekDay: (d) => { t.weekDay = d; return builder; },
          create: () => {
            const uid = String(state.nextTrigger++);
            const trig = { getUniqueId: () => uid, getHandlerFunction: () => fn, afterMs: t.after, everyMinutes: t.everyMinutes, everyDays: t.everyDays, atHour: t.atHour, weekDay: t.weekDay };
            if (state.triggers.length >= 20) throw new Error('This script has too many triggers.'); state.triggers.push(trig);
            return trig;
          }
        };
        return builder;
      },
      getProjectTriggers: () => state.triggers.slice(),
      deleteTrigger(trig) { state.triggers = state.triggers.filter((t) => t.getUniqueId() !== trig.getUniqueId()); }
    },
    HtmlService: fakeHtmlService(() => context)
  };

  return { globals, state, book, books, setContext: (c) => { context = c; } };
}

module.exports = { makeGas, captured, APP_DIR, FakeBook };
