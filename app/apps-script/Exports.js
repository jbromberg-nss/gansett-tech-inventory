// Exports saved in Drive (T80, ADR-0005 rule 78). An export a technician saves in Drive stays there until someone trashes it: the
// tool never deletes one. Each save is one Log line. The folders live outside the folder that holds the master record, and are
// named in Management → District (the one place for district values):
//   Exports folder          full files (names, emails) and AI-safe ones, unless the AI-safe folder below is set; each file is shared with
//                           the technician who saved it, and a full file also with the "Who may open named exports" list
//   AI-safe exports folder  a separate folder, shared read-only with the technicians
// A blank setting means the tool makes the folder in the tool account's own Drive the first time and fills the setting in. There is
// no nightly export of any kind: a file is saved only when a technician asks for it. Any technician may export a full file unless
// an admin has switched that to admins only (FULL_EXPORTS, Management → Exports; open by default).
var Exports = {
  FOLDER: 'tech-inventory-exports',
  AI_FOLDER: 'tech-inventory-exports-ai-safe',

  /** @return {string} 'technicians' (the default: any technician may export a full file) or 'admins' */
  who: function () {
    return Settings.get('FULL_EXPORTS') === 'admins' ? 'admins' : 'technicians';
  },

  /**
   * @return {string[]} the care list: who may open every named (full) export, from the District settings. District addresses only: the
   * District page refuses any other (review 2, M2), and an outside address that got into the tab by hand is left out here too.
   */
  viewers: function () {
    var v = District.get().values, domain = v.emailDomain;
    return String(v.exportViewers || '').split(/[,;\s]+/).filter(String).filter(function (a) { return a.split('@')[1] === domain; });
  },

  /**
   * A file or folder the tool makes starts private: a domain that shares new files by link with everyone in it never reaches an export, an
   * archive or an import (review 2, M3). The explicit shares come after. Where Drive refuses (a shared drive takes no such setting), an
   * export (strict) is not kept, because it names people; anything else goes on with a warning in the log.
   * @param {Object} item a Drive File or Folder
   * @param {boolean} strict true for a file that holds names: it is trashed and the save refused when it cannot be made private
   * @return {Object} item
   */
  privately: function (item, strict) {
    try { item.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); }
    catch (e) {
      Debug.write('warn', 'exports', 'could not make a new Drive item private: ' + Core.scrub(e && e.message));
      if (strict) {
        try { item.setTrashed(true); } catch (e2) { /* the message below says it was not saved */ }
        throw Debug.userError('Drive would not make the new file private, so the tool did not keep it. Nothing was saved.');
      }
    }
    return item;
  },

  /** Wider than private: anyone, anyone with the link, the domain or the domain with the link may open the folder. */
  open_: function (folder) {
    var access = folder.getSharingAccess();
    return access !== DriveApp.Access.PRIVATE;
  },

  /** @param {string} kind 'full' or 'ai' @return {{key: string, label: string, name: string}} the District setting that names that kind's folder */
  setting_: function (kind) {
    return kind === 'ai' ? { key: 'aiExportsFolder', label: 'AI-safe exports folder', name: Exports.AI_FOLDER } : { key: 'exportsFolder', label: 'Exports folder', name: Exports.FOLDER };
  },

  /** What Management → Exports shows about the folders (set in Management → District). */
  state: function () {
    var v = District.get().values;
    return { exportsFolder: v.exportsFolder || '', aiFolder: v.aiExportsFolder || '', viewers: Exports.viewers() };
  },

  /**
   * The Drive folder for this kind of file: the one named in the District settings, or (blank) one made in the tool account's own
   * Drive, outside the data folder, and written into the setting (one Log line, as any District change). A new AI-safe folder is
   * shared with every technician so they can read it. A folder the tool account cannot open is a plain message, never a silent new one.
   * @param {{email: string}} tech
   * @param {string} kind 'full' or 'ai'
   */
  folder_: function (tech, kind) {
    var v = District.get().values, s = Exports.setting_(kind), id = v[s.key];
    if (v.exportsFolder && v.exportsFolder === v.aiExportsFolder) {
      throw Debug.userError('The Exports folder and the AI-safe exports folder named in Management \u2192 District are the same folder, so nothing was saved: full files would land where every technician and AI tool reads. An admin names two different folders.');
    }
    if (id) {
      var named;
      try { named = DriveApp.getFolderById(id); }
      catch (e) { throw Debug.userError('The tool account cannot open the ' + s.label + ' named in Management \u2192 District. An admin checks the folder ID there, and that the tool account can edit that folder.'); }
      Exports.checkNamed_(named, s.label);
      return named;
    }
    var f = Exports.privately(DriveApp.createFolder(s.name), true);
    if (kind === 'ai') {
      try {
        var shared = Services.drive().shareFile(f.getId(), Store.read('Techs').map(function (t) { return t.email; }).filter(Exports.notTool_));
        if (shared.failed && shared.failed.length) Debug.write('warn', 'exports', 'Drive would not share the AI-safe folder with ' + shared.failed.length + ' technician(s): ' + shared.failed[0].status + ' ' + shared.failed[0].reason);
      } catch (e) { Debug.write('warn', 'exports', 'sharing the AI-safe folder failed: ' + (e && e.status)); }
    }
    var change = {};
    change[s.key] = f.getId();
    District.save(tech, change);
    return f;
  },

  /**
   * A folder an admin named must be private (shared with people one by one, never by link or with the whole domain: files made in it
   * would inherit that) and must not be the folder that holds the master record. A refusal is a plain message and nothing is saved.
   */
  checkNamed_: function (folder, label) {
    var wide;
    try { wide = Exports.open_(folder); }
    catch (e) { throw Debug.userError('Drive would not say who can open the ' + label + ' named in Management \u2192 District, so nothing was saved there. An admin names a folder in the tool account\u2019s own Drive, or leaves the setting blank.'); }
    if (wide) {
      throw Debug.userError('The ' + label + ' named in Management \u2192 District can be opened through a link or by the whole domain, and a file saved in it would be too. An admin sets its general access to Restricted in Drive (shares it with named people only), then it can be saved again.');
    }
    Exports.checkOutside_(folder, label);
    Exports.checkRelations_([{ folder: folder, label: label, ai: label === Exports.setting_('ai').label }].concat(Exports.otherNamed_(label)));
  },

  /** A folder shared by name with someone outside the district hands that person every file made in it (review 3, m8). */
  checkOutside_: function (folder, label) {
    var domain = District.get().values.emailDomain, outside = 0;
    try {
      folder.getEditors().concat(folder.getViewers()).forEach(function (u) { if (String(u.getEmail() || '').toLowerCase().split('@')[1] !== domain) outside++; });
    } catch (e) { return; /* Drive would not list them: the access check above is what refuses */ }
    if (outside) throw Debug.userError('The ' + label + ' named in Management \u2192 District is shared with ' + (outside === 1 ? 'someone' : outside + ' people') + ' outside ' + domain + ', and every file saved in it would be too. An admin removes them from the folder in Drive, then it can be saved again.');
  },

  /** The other exports folder the District settings name, when there is one the tool account can open (the pair is checked together). */
  otherNamed_: function (label) {
    var ai = label === Exports.setting_('ai').label, s = Exports.setting_(ai ? 'full' : 'ai'), id = District.get().values[s.key];
    if (!id) return [];
    try { return [{ folder: DriveApp.getFolderById(id), label: s.label, ai: !ai }]; } catch (e) { return []; }
  },

  /** The ids of a folder and of every folder above it (a Drive folder can have several parents). Stops after 30 folders. */
  chain_: function (folder) {
    var seen = {}, out = [], queue = [folder];
    while (queue.length && out.length < 30) {
      var f = queue.shift(), id = f.getId();
      if (seen[id]) continue;
      seen[id] = true;
      out.push(id);
      var up = f.getParents();
      while (up.hasNext()) queue.push(up.next());
    }
    return out;
  },

  /** Whether one folder is the other, or sits anywhere inside it, or holds it. */
  related_: function (a, b) {
    return Exports.chain_(a).indexOf(b.getId()) >= 0 || Exports.chain_(b).indexOf(a.getId()) >= 0;
  },

  /**
   * The one check of the exports folders (review 3, M3 and M4), used when the District settings are saved, before an export is saved
   * and before the AI-safe folder is shared with a technician. Drive passes a folder's readers down to everything inside it, so:
   * no named folder may be the folder that holds the master record (with its archives and imports), nor sit inside it, nor hold it (a
   * folder higher up gives its readers the Sheet); and the AI-safe folder and the folder of full files may not be the same, nor
   * either inside the other. A refusal is a plain message and nothing is saved or shared.
   * @param {{folder: Object, label: string, ai: boolean}[]} named the folders to check (the AI-safe one is marked ai)
   */
  checkRelations_: function (named) {
    var data = [], holders = DriveApp.getFileById(Settings.get('SHEET_ID')).getParents();
    while (holders.hasNext()) data.push(holders.next());
    named.forEach(function (n) {
      data.forEach(function (d) {
        if (Exports.related_(n.folder, d)) {
          throw Debug.userError('The ' + n.label + ' named in Management \u2192 District is, holds or sits inside the folder that holds the master record (with its archives and imports). Exports belong in a folder of their own, outside it.');
        }
      });
    });
    var ai = named.filter(function (n) { return n.ai; })[0], full = named.filter(function (n) { return !n.ai; })[0];
    if (ai && full && Exports.related_(ai.folder, full.folder)) {
      throw Debug.userError('The AI-safe exports folder and the Exports folder named in Management \u2192 District must be two separate folders, neither inside the other: a folder passes its readers to everything inside it, and the AI-safe one is read by every technician and by AI tools.');
    }
  },

  /**
   * The check at the moment the settings are saved (District.save, before the lock): the folders the save would leave, as far as the tool
   * account can open them (one it cannot open is refused later, when a file is saved there).
   * @param {?string} exportsId @param {?string} aiId
   */
  checkSettings_: function (exportsId, aiId) {
    var named = [];
    [[exportsId, 'full'], [aiId, 'ai']].forEach(function (p) {
      if (!p[0]) return;
      var s = Exports.setting_(p[1]);
      var folder;
      try { folder = DriveApp.getFolderById(p[0]); } catch (e) { return; /* not a folder the tool account can open: refused when a file is saved there */ }
      Exports.checkOutside_(folder, s.label);
      named.push({ folder: folder, label: s.label, ai: p[1] === 'ai' });
    });
    Exports.checkRelations_(named);
  },

  /**
   * Takes the AI-safe folder away from a technician who was removed (review 3, m1). The full files they saved stay shared with them: this
   * does not look for those.
   * @param {string} email the removed technician
   * @return {boolean} true when the folder was unshared (false: no folder named, or Drive refused)
   */
  unshareAiFolderFrom_: function (email) {
    try {
      var id = District.get().values.aiExportsFolder;
      if (!id || !Exports.notTool_(email)) return false;
      var r = Services.drive().unshareFile(id, [email]);
      return !r.failed;
    } catch (e) {
      Debug.write('warn', 'exports', 'taking the AI-safe folder away from a removed technician failed: ' + (e && e.status));
      return false;
    }
  },

  /**
   * A technician added after the AI-safe folder was made still needs to read it (rule 78): Save technician shares the folder the District
   * settings name, read-only, once the technician is saved. A failure is one warn line with no name and never stops the save.
   * @param {string} email the new technician
   * @return {boolean} true when the folder was shared
   */
  shareAiFolderWith_: function (email) {
    try {
      var id = District.get().values.aiExportsFolder;
      if (!id || !Exports.notTool_(email)) return false;
      Exports.checkNamed_(DriveApp.getFolderById(id), Exports.setting_('ai').label); // the same check as at every export: never the folder of the master record
      var r = Services.drive().shareFile(id, [email]);
      if (r.failed && r.failed.length) { Debug.write('warn', 'exports', 'sharing the AI-safe folder with a new technician failed: ' + r.failed[0].status); return false; }
      return true;
    } catch (e) {
      Debug.write('warn', 'exports', 'sharing the AI-safe folder with a new technician failed: ' + (e && e.name === 'UserError' ? 'the folder setting is not safe to share' : e && e.status));
      return false;
    }
  },

  /** The tool account itself needs no share (it owns the file). */
  notTool_: function (email) {
    var me = '';
    try { me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase(); } catch (e) { me = ''; }
    return String(email || '').toLowerCase() !== me;
  },

  /**
   * Saves a file made by Views.file in Drive: a second file the same day keeps the first (-2, -3), the technician who saved it may
   * open it, a full file also opens for the care list, and one Log line says who saved what, where. The content is not sent back to the page.
   * @param {{email: string}} tech
   * @param {{filename: string, csv: string, rows: number}} file
   * @param {string} kind 'full' or 'ai'
   * @return {{filename: string, rows: number, saved: {folder: string, name: string, url: string, sharedWith: number, shareProblem: string}}}
   */
  save: function (tech, file, kind) {
    var folder = Exports.folder_(tech, kind), name = file.filename, n = 1;
    while (folder.getFilesByName(name).hasNext()) name = file.filename.replace(/\.csv$/, '-' + (++n) + '.csv');
    var made = Exports.privately(folder.createFile(name, file.csv, 'text/csv'), true);
    var who = [tech.email].concat(kind === 'full' ? Exports.viewers() : []).filter(Exports.notTool_), problem = '';
    try {
      var shared = Services.drive().shareFile(made.getId(), who);
      if (shared.failed && shared.failed.length) {
        // Some of them got it: say how many did not, never who (no address in a message or a log line).
        Debug.write('warn', 'exports', 'Drive would not share an export with ' + shared.failed.length + ' of ' + who.length + ' addresses: ' + shared.failed[0].status + ' ' + shared.failed[0].reason);
        problem = 'The file is saved, but Drive would not share it with ' + shared.failed.length + (shared.failed.length === 1 ? ' person' : ' people') + (shared.shared.length ? ' (it is shared with ' + shared.shared.length + ' others)' : '') + '. An admin can open it in the exports folder and share it.';
      }
      who = shared.shared;
    } catch (e) {
      Debug.write('warn', 'exports', 'sharing an export failed: ' + (e && e.status));
      problem = 'The file is saved, but Drive would not share it with you. An admin can open it in the exports folder and share it.';
      who = [];
    }
    var tx = Store.tx(tech.email, 'Save an export in Drive');
    tx.log({ system: 'Setting', field: 'export saved', old: '', 'new': name + ' (' + (kind === 'ai' ? 'AI-safe' : 'full') + ', ' + file.rows + ' rows) in ' + folder.getName() });
    Store.withLock(function () { Store.commit(tx); });
    return { filename: name, rows: file.rows, saved: { folder: folder.getName(), name: name, url: made.getUrl(), sharedWith: who.length, shareProblem: problem } };
  }
};
