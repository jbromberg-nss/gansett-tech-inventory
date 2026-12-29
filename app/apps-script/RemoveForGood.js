// Remove for good (T80, ADR-0005 rule 80, rule 10): an admin takes a deleted device out of Deleted devices altogether. It is for a
// device deleted under a mistyped serial: the serial is then free to be added again. A copy of the whole master record is made
// first (no copy, no removal: the same copy Remove old Log rows makes), the row leaves Deleted_Devices, and one Log line says who
// removed which serial. It cannot be undone (the copy still holds the row), and it touches nothing in Google Admin. Only a device
// that is deleted now may be removed this way; a device in inventory is deleted first. The Log keeps every earlier entry for the serial.
var RemoveForGood = {
  /**
   * @param {{email: string, admin: boolean}} tech the admin
   * @param {string} serial a serial in Deleted devices
   * @return {{ok: boolean, serial: string, txId: string, copies: Object[], message: string}}
   */
  run: function (tech, serial) {
    if (!tech || !tech.admin) throw Debug.userError('Only admins can remove a deleted device for good.');
    serial = Actions.serial(serial);
    var look = RemoveForGood.check_(serial);
    if (look) throw Debug.userError(look);
    var copy = Archive.batchCopy(tech, 'before', 'Remove ' + serial + ' for good');
    if (copy.error) throw Debug.userError('No copy was made, so ' + serial + ' was not removed: ' + copy.error);
    return Store.withLock(function () {
      var again = RemoveForGood.check_(serial); // read again, inside the lock: another admin may have been first
      if (again) return { ok: false, message: again, copies: [copy] };
      var rows = Store.read('Deleted_Devices').filter(function (a) { return a.serial === serial; });
      var tx = Store.tx(tech.email, 'Remove for good');
      rows.forEach(function (r) { tx.del('Deleted_Devices', r._row); });
      tx.log({ serial: serial, system: 'Setting', field: 'removed for good', old: 'in Deleted devices', 'new': '' });
      Store.commit(tx);
      return { ok: true, serial: serial, txId: tx.id, copies: [copy], message: serial + ' was removed for good. It can be added again.' };
    });
  },

  /** @return {string} why this serial cannot be removed (plain words), or '' when it can */
  check_: function (serial) {
    if (!/^[A-Z0-9-]{4,30}$/.test(serial)) return 'A serial is 4 to 30 letters, digits or dashes.';
    if (Store.read('Devices').some(function (d) { return d.serial === serial; })) return serial + ' is in inventory, not deleted. Delete it first; only a deleted device can be removed for good.';
    if (!Store.read('Deleted_Devices').some(function (a) { return a.serial === serial; })) return 'No deleted device with that serial.';
    if (Store.read('Waiting').some(function (w) { return w.serial === serial; })) return 'A Google Admin write for ' + serial + ' still waits. Approve or reject it under Management \u2192 Status first.';
    return '';
  }
};
