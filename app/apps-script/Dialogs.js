// Dialogs: what the page's dialogs ask the server when they open, instead of reading whatever list the page happens to hold, and the check of a
// change whose answer never came. All of it only reads: nothing here writes the record, the Log or Google Admin.
//
//  - `people`: every person of the user list, at every school, in the shape Search's list has them (the pickers filter these as the technician types).
//  - `devices`: every device at every school (the Swap and "Assign a device" pickers).
//  - `device`: what one device is now (school, role, user, stamp), so a dialog states the device as it is, not as a list read earlier had it.
//  - `holds`: the other devices a person has at every school, with the stamp each had, for "What happens to their other device?" (rules 66, 69).
//    The page used to work this out from one school's list; a student whose other device is at another school was never asked about it.
//  - `changedSince`: for a change the page started and never heard back about (the connection dropped, the call timed out), whether the record of its
//    devices changed since the stamps the page held when it started: who, when, what. The page says "saved" or "not saved" only from this.

var Dialogs = {
  // The web app's own address (a frame in Apps Script cannot call top.location.reload(); it can replace the address). '' where there is none.
  execUrl: function () {
    try { return String(ScriptApp.getService().getUrl() || ''); } catch (e) { return ''; }
  },

  // @param {string} what 'people', 'assign' (people and the device), 'devices' (every device and the device), 'holds' (a person's other devices), 'device'
  // @param {string} arg the serial, or the person's email for 'holds' @param {string=} other 'holds': a serial to leave out (the device being given)
  facts: function (what, arg, other) {
    if (what === 'people') return { people: Dialogs.people() };
    if (what === 'assign') return { people: Dialogs.people(), device: Dialogs.device(arg) };
    if (what === 'devices') return { devices: Views.searchList('').devices, device: arg ? Dialogs.device(arg) : null };
    if (what === 'holds') return Dialogs.holds(arg, other);
    if (what === 'device') return { device: Dialogs.device(arg) };
    throw Debug.userError('That is not something a dialog can ask.');
  },

  people: function () {
    var flagged = Flags.namesByPerson();
    return Store.read('People').map(function (p) { return Views.personRow_(p, flagged); });
  },

  // One device as it is now: in inventory, or deleted (then only what the Deleted_Devices row holds).
  device: function (serial) {
    var s = Actions.serial(serial);
    var d = Store.read('Devices').filter(function (x) { return x.serial === s; })[0];
    if (d) return { serial: d.serial, inInventory: true, school: d.school, role: d.role, number: d.number, room: d.room, person: d.person, updated: d.updated };
    var g = Store.read('Deleted_Devices').filter(function (x) { return x.serial === s; })[0];
    return { serial: s, inInventory: false, deleted: !!g, school: g ? g.school : '', role: g ? g.role : '', number: '', room: '', person: '', updated: '' };
  },

  // The devices a person holds at every school, except `except`. The page asks "what happens to it?" about exactly these, and sends their serials
  // back with the answer (opts.othersNamed), so a device that arrived since is asked about again instead of being spared unseen.
  holds: function (email, except) {
    var e = Actions.email(email), skip = Actions.serial(except);
    var p = Store.read('People').filter(function (x) { return x.email === e; })[0];
    var devices = Store.read('Devices').filter(function (d) { return d.person === e && d.serial !== skip; })
      .map(function (d) { return { serial: d.serial, school: d.school, role: d.role, number: d.number, updated: d.updated }; });
    return { email: e, name: p ? (p.firstName + ' ' + p.lastName).trim() : '', role: p ? p.role : '', school: p ? p.school : '', devices: devices };
  },

  CHECK_MAX: 2500, WHO_MAX: 300,
  // @param {Object<string,string>} seen serial -> the stamp (Updated) the page held when the change started
  // @param {string[]=} serials devices the change named that the page held no stamp for
  // @return {{changed: Object[], changedCount: number, gone: string[], same: number, latest: Object[]}} `changed`: each device whose record is not at the stamp,
  //   with who changed it last, when and what (the newest Record row); `gone`: no longer in inventory; `latest`: the same for a device with no stamp
  changedSince: function (seen, serials) {
    seen = seen && typeof seen === 'object' && !Array.isArray(seen) ? seen : {};
    var by = {};
    Store.read('Devices').forEach(function (d) { by[d.serial] = d; });
    var keys = Object.keys(seen).slice(0, Dialogs.CHECK_MAX), changed = [], gone = [], same = 0;
    keys.forEach(function (k) {
      var s = Actions.serial(k), d = by[s];
      if (!d) gone.push(s); else if (String(seen[k]) !== d.updated) changed.push(d.serial); else same++;
    });
    var bare = (serials || []).map(Actions.serial).filter(function (s) { return seen[s] === undefined && by[s]; }).slice(0, 20);
    var who = Actions.staleWho(changed.slice(0, Dialogs.WHO_MAX));
    return { changed: who, changedCount: changed.length, gone: gone, same: same, latest: bare.length ? Actions.staleWho(bare) : [] };
  }
};
