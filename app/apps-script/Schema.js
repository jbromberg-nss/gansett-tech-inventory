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
    // Repair: "due <date>; ticket <n>; loaner <serial>; problem: <text>" while in repair (T35).
    // Lent: "to <email>; for <serial>; due <date>" on a repair loaner while it is out.
    // Mac: typed or imported for devices no other system reports, so Meraki can be asked (T31).
    Devices: ['Serial', 'School', 'Role', 'Number', 'Person', 'Room', 'Model', 'Notes', 'Warranty_End', 'Repair', 'Lent', 'Mac', 'Updated'],
    // Deleted devices, kept with everything known about them. Undelete moves a row back.
    // (Not "Archive": that word is only for copies of the whole master record.)
    // Deleted_By: the technician's email (rows from before it was added get it from the Log by Tx_Id).
    // Last_Known: what Google Admin and PDQ last said, as text, saved at the moment of deletion
    // because the nightly copies drop a deleted device within a day (T47). Both columns are last,
    // so a copy set up before them only gains header cells (Store.ensureStructure).
    Deleted_Devices: ['Serial', 'School', 'Role', 'Number', 'Person', 'Room', 'Model', 'Notes', 'Warranty_End', 'Repair', 'Lent', 'Mac', 'Updated',
      'Deleted', 'Reason', 'Tx_Id', 'Deleted_By', 'Last_Known'],
    // People, copied each night from GAdmin users and IIQ user records. Nobody types them in.
    People: ['Email', 'First_Name', 'Last_Name', 'Role', 'Second_ID', 'Grade', 'Grade_Source',
      'School', 'School_Source', 'Transition', 'Suspended', 'Org_Unit', 'Last_Login', 'In_Iiq', 'Refreshed'],
    // People who have left the user list: one row each, written by the nightly People copy at the
    // moment it stops seeing them, so a name survives in history, owners and Audit (T48). Removed is
    // the day it was first noticed. No Second_ID: it is only for names. Lookups use People first.
    Former_People: ['Email', 'First_Name', 'Last_Name', 'Role', 'School', 'Grade', 'Removed'],
    // Who may open the page. Role is "admin" or "tech"; Home_Schools is space-separated.
    Techs: ['Email', 'Role', 'Home_Schools'],
    // Every change, one row per field, grouped by Tx_Id. Never edited or deleted.
    Log: ['Tx_Id', 'When', 'Tech', 'Action', 'Serial', 'Person', 'System', 'Field', 'Old', 'New', 'Result'],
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
    // Meraki clients nobody claims (T31): no record, GAdmin or PDQ MAC, not a
    // private Wi-Fi address, not on a skipped SSID (Audit.unclaimed).
    Meraki_Unclaimed: ['Mac', 'Network', 'Description', 'Manufacturer', 'Os', 'Ssid', 'Switchport', 'Ip', 'First_Seen', 'Last_Seen', 'Copied'],
    // Devices whose GAdmin half waits while Google Admin writes are off (T37).
    Waiting: ['Serial', 'Since', 'Tx_Id', 'Tech'],
    // Until: blank hides for good; a date brings the finding back after it (T13).
    Audit_Hidden: ['Finding_Id', 'Tech', 'When', 'Note', 'Until'],
    // The district's own values (District.js): email domain, student and staff ID digits.
    // Not people, but district data: it lives here, in the one file agents never open.
    // Rows are Setting, Value, Meaning; the three settings are written on Management → District.
    District: ['Setting', 'Value', 'Meaning'],
    // Faults only, identity-free (person tokens, never names, emails or numbers).
    Debug_Log: ['When', 'Level', 'Where', 'Message']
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

  toRow: function (tab, obj) {
    return Schema.tabs[tab].map(function (h) {
      var v = obj[Schema.key(h)];
      return v === undefined || v === null ? '' : String(v);
    });
  }
};
