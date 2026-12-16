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
const captured = { lines: [], errors: [] };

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
  }
  getName() { return this.name; }
  getSheetId() { return this.id; }
  getLastRow() { return this.rows.length; }
  // The grid Google counts against the 20 million cells: a new tab is 1000 x 26 until
  // columns are deleted; rows grow as rows are appended. maxRowsOverride lets a test
  // stand in for a very long Log without building it.
  getMaxRows() { return this.maxRowsOverride || Math.max(1000, this.rows.length); }
  getMaxColumns() { return this.maxCols === undefined ? 26 : this.maxCols; }
  deleteColumns(start, n) {
    if (n >= this.getMaxColumns()) throw new Error('fake Sheets: cannot delete every column');
    this.maxCols = this.getMaxColumns() - n;
    this.rows.forEach((r) => r.splice(start - 1, n));
  }
  insertColumnsAfter(after, n) { this.maxCols = this.getMaxColumns() + n; }
  width() { return this.rows.reduce((w, r) => Math.max(w, r.length), 0); }
  getDataRange() {
    const w = Math.max(1, this.width());
    const vals = this.rows.length ? this.rows.map((r) => Array.from({ length: w }, (_, i) => (r[i] === undefined ? '' : r[i]))) : [['']];
    return { getValues: () => vals.map((r) => r.slice()) };
  }
  getRange(row, col, nr, nc) {
    const sheet = this;
    return {
      getValues() {
        const out = [];
        for (let r = 0; r < nr; r++) {
          const src = sheet.rows[row - 1 + r] || [];
          out.push(Array.from({ length: nc }, (_, c) => (src[col - 1 + c] === undefined ? '' : src[col - 1 + c])));
        }
        return out;
      },
      setNumberFormat() { return this; }, // every fake cell is text already
      setValues(vals) {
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
    if ('stringValue' in v) return String(v.stringValue);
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
          if (ranges.length > 100) throw new Error('fake Sheets: too many ranges in one request');
          return {
            spreadsheetId,
            valueRanges: ranges.map((range) => {
              const m = /^'?([^'!]+)'?!([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
              if (!m) throw new Error('fake Sheets: cannot read range ' + range);
              const sheet = book.getSheetByName(m[1]);
              if (!sheet) throw new Error('fake Sheets: no sheet ' + m[1]);
              const col = (L) => L.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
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
        if (book.failNextBatch) { book.failNextBatch = false; throw new Error('fake Sheets: injected failure'); }
        const staged = new Map(book.sheets.map((s) => [s.id, s.rows.map((r) => r.slice())]));
        for (const req of resource.requests) {
          const kind = Object.keys(req)[0];
          const body = req[kind];
          if (kind === 'appendCells') {
            const rows = staged.get(body.sheetId);
            if (!rows) throw new Error('fake Sheets: no sheet id ' + body.sheetId);
            body.rows.forEach((r) => rows.push(r.values.map(cellText)));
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
            rows.splice(body.range.startIndex, body.range.endIndex - body.range.startIndex);
          } else {
            throw new Error('fake Sheets: request ' + kind + ' is not faked');
          }
        }
        book.sheets.forEach((s) => { s.rows = staged.get(s.id); });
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
    nextTrigger: 1,
    echo: !!opts.echo
  };
  const books = {};
  const book = books[state.props.SHEET_ID] = new FakeBook(state.props.SHEET_ID, state.owner);
  // Drive: folders and files by id; the master record sits in a "Docs" folder.
  const iter = (list) => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const drive = state.drive = { files: {}, root: null, made: 0 };
  class FakeFolder {
    constructor(name, parent) { this.name = name; this.parent = parent; this.folders = []; this.id = 'folder-' + (++drive.made); }
    getName() { return this.name; }
    getId() { return this.id; }
    getFoldersByName(n) { return iter(this.folders.filter((f) => f.name === n)); }
    createFolder(n) { const f = new FakeFolder(n, this); this.folders.push(f); return f; }
    getFiles() { return iter(Object.values(drive.files).filter((f) => f.folder === this && !f.trashed)); }
    getFilesByName(n) { return iter(Object.values(drive.files).filter((f) => f.folder === this && !f.trashed && f.name === n)); }
    createFile(name, content, mime) { const f = new FakeFile('file-' + (++drive.made), name, this); f.content = String(content); f.mime = mime || 'text/plain'; return f; }
  }
  class FakeFile {
    constructor(id, name, folder) { this.id = id; this.name = name; this.folder = folder; this.trashed = false; this.updated = new Date(); drive.files[id] = this; }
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
          put: (k, v) => { cacheStore[k] = String(v); },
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
      flush() {},
      ProtectionType: { SHEET: 'SHEET', RANGE: 'RANGE' }
    },
    Sheets: fakeSheetsService(books),
    DriveApp: {
      getFileById(id) { const f = drive.files[id]; if (!f || f.trashed) throw new Error('fake DriveApp: no file ' + id); return f; },
      getRootFolder: () => drive.root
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
          setProperty(k, v) { state.props[k] = String(v); return this; },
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
      getEffectiveUser: () => ({ getEmail: () => state.owner })
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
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
          atHour: (h) => { t.atHour = h; return builder; },
          onWeekDay: (d) => { t.weekDay = d; return builder; },
          create: () => {
            const uid = String(state.nextTrigger++);
            const trig = { getUniqueId: () => uid, getHandlerFunction: () => fn, afterMs: t.after, everyDays: t.everyDays, atHour: t.atHour };
            state.triggers.push(trig);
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
