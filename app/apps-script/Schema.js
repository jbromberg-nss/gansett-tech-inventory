// Schema: one tab per record type, header in row 1, columns declared here.
// Store.ensureStructure creates missing tabs, refuses header drift, and locks
// every tab (nobody edits the master record by hand). Later tickets add
// columns and tabs (nightly GAdmin/PDQ copies, Findings, Rules); add them here.
//
// Every cell is written as text, so leading zeros (Asset IDs, student numbers)
// survive and nothing is read as a formula. Dates are ISO strings.

var Schema = {
  tabs: {
    // The master record: one row per device in inventory (T08).
    // Model is typed only for devices GAdmin and PDQ never see (equipment); the
    // nightly copies show it for the rest.
    // There is no repair or lent state (ADR-0005 rule 55): a repair is an IIQ ticket, loaners are not lent here.
    // Mac: typed or imported for devices no other system reports, so Meraki can be asked (T31).
    // Name: what the device calls itself, kept for equipment (a printer's or panel's hostname, typed or offered from
    // Meraki when its MAC is typed, T63, ADR-0005 rule 53). Last column, so a copy set up before it only gains a
    // header cell (Store.ensureStructure); in Deleted_Devices too, which is why it follows Last_Known there.
    // Deliberate_Spare (rule 88): "yes" when a technician answered Audit's "Spare in PDQ: deliberate?" with "Deliberately a spare";
    // that Windows spare then stays in PDQ without a finding. Last column, so an older copy only gains a header cell; kept in
    // Deleted_Devices too, so Undo of a delete puts the answer back with the device.
    Devices: ['Serial', 'School', 'Role', 'Number', 'Person', 'Room', 'Model', 'Notes', 'Warranty_End', 'Mac', 'Updated', 'Name', 'Deliberate_Spare'],
    // Deleted devices, kept with everything known about them. Undelete moves a row back.
    // (Not "Archive": that word is only for copies of the whole master record.)
    // Deleted_By: the technician's email (rows from before it was added get it from the Log by Tx_Id).
    // Last_Known: what Google Admin and PDQ last said, as text, saved at the moment of deletion
    // because the nightly copies drop a deleted device within a day (T47). Both columns are last,
    // so a copy set up before them only gains header cells (Store.ensureStructure).
    Deleted_Devices: ['Serial', 'School', 'Role', 'Number', 'Person', 'Room', 'Model', 'Notes', 'Warranty_End', 'Mac', 'Updated',
      'Deleted', 'Reason', 'Tx_Id', 'Deleted_By', 'Last_Known', 'Name', 'Deliberate_Spare'],
    // People, copied each night from GAdmin users and IIQ user records. Nobody types them in, except a manual user (rule 96).
    // Kind: "manual" for a person a technician added by hand (T85): Email then holds the internal key `manual-0001`, never an
    // email, and the nightly copy neither writes nor removes the row; blank for everyone the copy writes. Note: a manual user's
    // note (free text, 200 characters; AI-safe exports scrub it like any free text). Both are last, so a copy set up before them
    // only gains header cells (Store.ensureStructure).
    // Google_Id: Google's own id for the account, which stays when the address is renamed (m4): with Second_ID it is how a renamed address
    // is told from a leaver and a newcomer. Last, so a copy set up before it only gains a header cell.
    People: ['Email', 'First_Name', 'Last_Name', 'Role', 'Second_ID', 'Grade', 'Grade_Source',
      'School', 'School_Source', 'Transition', 'Suspended', 'Org_Unit', 'Last_Login', 'In_Iiq', 'Refreshed', 'Kind', 'Note', 'Google_Id'],
    // People who have left the user list: one row each, written by the nightly People copy at the
    // moment it stops seeing them, so a name survives in history, owners and Audit (T48). Removed is
    // the day it was first noticed. Lookups use People first. Second_ID and Google_Id (last, so an older copy only gains header cells) are kept
    // only to recognise a renamed address as the same person when a new account shows the same ones (m4); nothing else reads them.
    Former_People: ['Email', 'First_Name', 'Last_Name', 'Role', 'School', 'Grade', 'Removed', 'Second_ID', 'Google_Id'],
    // Each technician's own page settings (T51, ADR-0005 rule 33): one row per technician and setting. Key is school,
    // group, search, colorder, sort or filters; Value is JSON; Updated is when it last changed. Written only by the
    // page's own savePrefs, for the signed-in technician, never in the Log, never exported; archives copy it.
    Tech_Prefs: ['Email', 'Key', 'Value', 'Updated'],
    // Who may open the page. Role is "admin" or "tech"; Home_Schools is space-separated.
    // Batch_Fix (T61, rule 49): which Audit batch fixes the technician may accept, as words
    // "mine", "move", "district" ("none" for no box ticked). Blank means "mine move", the default.
    // Last column, so a copy set up before it only gains a header cell (Store.ensureStructure).
    Techs: ['Email', 'Role', 'Home_Schools', 'Batch_Fix'],
    // Every change, one row per field, grouped by Tx_Id. Never edited or deleted.
    Log: ['Tx_Id', 'When', 'Tech', 'Action', 'Serial', 'Person', 'System', 'Field', 'Old', 'New', 'Result'],
    // The Log's two summaries (LogIndex.js, ADR-0005 rule 16's six-year Log): what Audit's look-back and the device page, person page and Undo
    // would otherwise read the whole Log for. Both are derived from the Log and can be thrown away at any time: a missing tab, an empty one or one
    // that no longer fits the Log is simply not used (the code reads the Log itself, as before) and is built again. Rows 2 to 5 are the
    // header of the summary (covers: the last Log row it holds; check: a fingerprint of that row and a few others; shape; extra), the rows
    // below are its body. Log_Checkpoint holds the Audit look-back's folded result; Log_Index holds, per serial and per person, the Log rows
    // that name them, and per block of Log rows the range of Tx_Ids. Neither holds anything the Log does not already hold, and Remove old
    // Log rows empties both in the same write that removes the rows. Never exported, never written by hand.
    Log_Checkpoint: ['Part', 'Value'],
    Log_Index: ['Part', 'Value'],
    // Nightly copies (Copies.js). Never written by a tech's action, never in the Log.
    GAdmin_Copy: ['Serial', 'Device_Id', 'Model', 'Org_Unit', 'Status', 'Annotated_User', 'Annotated_Location',
      'Asset_Id', 'Notes', 'Last_Sync', 'Latest_User', 'Active_Days', 'Last_Active', 'Wifi_Mac', 'Ethernet_Mac',
      'Last_Ip', 'Wan_Ip', 'Auto_Update', 'Disabled_Seen', 'Dupes', 'Copied'],
    // Active IIQ students with no Google account, from the people copy's last page.
    IIQ_Only: ['Email', 'First_Name', 'Last_Name', 'School', 'Grade', 'Copied'],
    // Every GAdmin org unit path, copied with the devices (Audit's class-year OU check).
    OU_Copy: ['Path', 'Copied'],
    // One row per device per active day: who was signed in last that day, as
    // the nightly GAdmin copy saw it the night after (Copies.recordUsage).
    // Kept 45 days. Audit's swap and wrong-device checks read it.
    Usage: ['Key', 'Serial', 'Date', 'User', 'Minutes'],
    // Local_User: "yes" when the last user signed in to an account on the device itself (HOST\\name).
    // Dupes: how many PDQ (or GAdmin) records carried this serial in the last run, when more than one.
    // Chassis: PDQ's chassis text ("Notebook", "Desktop", "Convertible, Docking Station"). A desktop needs
    // a room (T46). Last column, so a copy set up before it only gains a header cell (Store.ensureStructure).
    PDQ_Copy: ['Serial', 'Hostname', 'Model', 'Last_User', 'Last_Seen', 'Mac', 'Local_User', 'Dupes', 'Copied', 'Chassis'],
    // Where Meraki last saw each school-day loaner (Copies.steps.merakiLoaners,
    // Audit's off-network check). Last_Seen is blank when Meraki never saw it.
    Meraki_Copy: ['Serial', 'Mac', 'Last_Seen', 'Network', 'Ap', 'Ssid', 'Copied'],
    // Devices whose GAdmin half waits (T37, T75, T79): writes are off, an admin has not approved yet (rule 71), or the change
    // touched many devices and the timed drain has not reached it (rule 90). One row per device and transaction.
    // Fields: JSON of what was queued (action, the Log rows' field, old and new, the history line, spare text, OU to restore);
    // the drain never writes these values, it writes what the record says when it runs (GAdminQueue). Device_Id: from the nightly
    // copy, so the write needs no search. Approval: 'wait' = an admin must approve first, 'yes' = approved, blank = none needed.
    // Error and Tries: the last failed attempt; Last_Try: when the drain last tried it. All after Tech, so a copy set up before
    // them only gains header cells (Store.ensureStructure).
    Waiting: ['Serial', 'Since', 'Tx_Id', 'Tech', 'Fields', 'Device_Id', 'Approval', 'Error', 'Tries', 'Last_Try'],
    // Until: blank hides for good; a date brings the finding back after it (T13).
    // List (D14): for a one-list finding (Missing numbers, annotate, ...) the items the hide saw, space separated; an item added later shows
    // the finding again. Last column, so an older copy only gains a header cell (Store.ensureStructure).
    Audit_Hidden: ['Finding_Id', 'Tech', 'When', 'Note', 'Until', 'List'],
    // The summer wizard's choices (Rollover.js, T62): one row per school year, step and school, State "done",
    // "hand" (an admin does it by hand) or "skip" (skipped this year). No row means not chosen yet.
    // Nothing else is kept: what each step expects is read afresh from the OUs.
    Summer_Steps: ['School_Year', 'Step', 'State', 'Tech', 'When', 'School'], // School: the school a choice is for (T82, rule 86); blank for step 0, the school calendar
    // The school calendar (Calendar.js, T76, rule 92): one row per row of a loaded calendar file (the columns of
    // docs/school-calendar-format.md: date, end, kind, name, school), stamped with the school year it belongs to ("2026-27"),
    // who loaded it and when. A load replaces that school year's rows. A tab that still holds an old `snow-day` or `open` row
    // (rule 93, withdrawn 2026-12-22) loads fine: those kinds are ignored. Archives copy the tab like every other.
    Calendar: ['Date', 'End', 'Kind', 'Name', 'School', 'School_Year', 'Loaded_By', 'Loaded_At'],
    // The district's own values (District.js): email domain, student and staff ID digits.
    // Not people, but district data: it lives here, in the one file agents never open.
    // Rows are Setting, Value, Meaning; the three settings are written on Management → District.
    District: ['Setting', 'Value', 'Meaning'],
    // One row per school, in the order the Management → Schools buttons show them (T57, T59, ADR-0005 rule 45).
    // Code is permanent: the key in every record. The OU columns are paths in Google Admin; blank means "leave the
    // OU alone". Student_Ou is a pattern, `<class year>` standing for the year. One OU per role that has one
    // (rule 38). Usage holds only this school's usage-check switches that differ from the start values, as JSON
    // ({ "unused:kiosk": true }). Written on Management → Schools; nobody edits it by hand.
    // Ranges (T72, rule 65): the number range of each numbered role that has one, as JSON
    // ({ "lab station": "1-24" }); blank means no range. Iiq_Location (the name IIQ gives the school's people), Host_Prefix
    // (what its Windows hostnames start with) and Transition_Ou (T70, rule 45) come before it; blank means none. All of
    // them are last, so a copy set up before them only gains header cells (Store.ensureStructure).
    // Lowest_Device_Grade (rule 74) is the lowest grade at this school that has its own device ("3" at the sample elementary school);
    // blank means every grade does. "Student has no assigned device" stays quiet for a lower grade.
    Schools: ['Code', 'Name', 'Staff_Ou', 'Student_Ou', 'Spare_Ou', 'Library_Loaner_Ou', 'Repair_Loaner_Ou', 'Lab_Station_Ou', 'Kiosk_Ou', 'Usage',
      'Iiq_Location', 'Host_Prefix', 'Transition_Ou', 'Ranges', 'Lowest_Device_Grade'],
    // Faults only, identity-free (person tokens, never names, emails or numbers).
    Debug_Log: ['When', 'Level', 'Where', 'Message'],
    // Student flags (Flags.js, T85, ADR-0005 rule 94): one row per person and flag. Person is the People key (an email, or
    // `manual-0001` for a manual user); Flag is a name from the District setting "Student flags" (OOD to start); Note is one line
    // of free text, up to 200 characters, any technician edits it (scrubbed in AI-safe exports); Set_By and Set_At are who last
    // set the flag or its note and when (the transaction's own time, which Undo checks to see that nothing changed it since).
    // A flag changes no Audit check. Archives copy the tab like every other. Written only by Flags.js, never by hand.
    Person_Flags: ['Person', 'Flag', 'Note', 'Set_By', 'Set_At'],
    // A school's list of rooms (Rooms.js, ADR-0005 rule 6): one row per school and room, so a technician picks a room instead of typing
    // it. In_Use is "no" for a room an admin took off the list (the row stays, so the Log and Undo can say what it was); blank
    // counts as "yes". A school with no room in use has no list: its rooms are free text, exactly as before. A copy set up before the
    // tab existed still works (no school has a list, so every room is free text); the tab is made by setupSheet or by an admin's
    // first save. Written only by Rooms.js, never by hand; archives copy the tab like every other.
    Rooms: ['School', 'Room', 'In_Use']
  },

  // Row object keys are the header names with the first letter lower-cased and
  // underscores removed: Warranty_End -> warrantyEnd, Second_ID -> secondId.
  key: function (header) {
    var parts = header.split('_');
    return parts.map(function (p, i) {
      if (i === 0) return p.charAt(0).toLowerCase() + p.slice(1);
      return p === 'ID' ? 'Id' : p;
    }).join('');
  },

  toObject: function (tab, row) {
    var o = {};
    Schema.tabs[tab].forEach(function (h, i) { o[Schema.key(h)] = row[i] === undefined || row[i] === null ? '' : String(row[i]); });
    return o;
  },

  // A tab's header as read from the Sheet: every cell as trimmed text, the blank cells at the end dropped.
  headerOf: function (values) {
    var h = ((values && values[0]) || []).map(function (c) { return String(c == null ? '' : c).trim(); });
    while (h.length && h[h.length - 1] === '') h.pop();
    return h;
  },

  // How a tab's header compares with its schema: 'ok' (the same), 'short' (the start of the schema: the tab was set up
  // before columns were added at its end, so those columns read blank and the next write adds them), 'long' (the schema is the
  // start of the header: a newer version of the tool added columns at the end and this one was put back, a rollback in Manage
  // deployments. The known columns read and write as always, by position, and the extra ones are left alone) or 'bad'.
  headerState: function (tab, header) {
    var want = Schema.tabs[tab];
    if (header.join('|') === want.join('|')) return 'ok';
    if (header.length > want.length && header.slice(0, want.length).join('|') === want.join('|')) return 'long';
    return header.length > 0 && header.length < want.length && header.join('|') === want.slice(0, header.length).join('|') ? 'short' : 'bad';
  },

  // A tab's rows read by the NAMES in its own header (District and Schools, which a code refresh can meet before setupSheet
  // has run): a column the schema has and the tab lacks reads blank, a column the tab has and the schema lacks is ignored.
  // values: the whole tab, header first. Returns { rows (objects with _row), header, missing, extra, state }.
  byHeader: function (tab, values) {
    var header = Schema.headerOf(values), want = Schema.tabs[tab], at = {};
    header.forEach(function (h, i) { if (h && !(h in at)) at[h] = i; });
    var rows = values.slice(1).map(function (r, i) {
      var o = { _row: i + 2 };
      want.forEach(function (h) {
        var v = h in at ? r[at[h]] : '';
        o[Schema.key(h)] = v === undefined || v === null ? '' : String(v);
      });
      return o;
    });
    return {
      rows: rows, header: header, state: Schema.headerState(tab, header),
      missing: want.filter(function (h) { return !(h in at); }),
      extra: header.filter(function (h, i) { return h && want.indexOf(h) < 0; })
    };
  },

  // One sentence for a tab whose header is not the schema's, for the Management page ('' when it is). `saving` says what
  // a save does: a short header is widened by the first write, anything else is refused until setupSheet or a person fixes it.
  headerProblem: function (tab, found) {
    if (found.state === 'ok') return '';
    var parts = [];
    if (found.missing.length) parts.push('has no ' + found.missing.join(', ') + ' column' + (found.missing.length === 1 ? '' : 's') + ' (read as blank)');
    if (found.extra.length) parts.push('has ' + (found.extra.length === 1 ? 'a column' : 'columns') + ' the tool does not know (' + found.extra.join(', ') + '), ignored');
    if (!parts.length) parts.push('has its columns not in the usual order (read by name)');
    return 'The ' + tab + ' tab ' + parts.join(' and ') + '. ' + (found.state === 'short'
      ? 'The first save adds the columns (setupSheet() does too).'
      : found.state === 'long'
        ? 'A save leaves them as they are.'
        : 'Saving is refused until the header is put back as the tool made it (setupSheet() adds missing columns at the end but does not reorder or remove any).');
  },

  toRow: function (tab, obj) {
    return Schema.tabs[tab].map(function (h) {
      var v = obj[Schema.key(h)];
      return v === undefined || v === null ? '' : String(v);
    });
  }
};
