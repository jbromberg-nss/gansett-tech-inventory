# 5. The rules every part of the tool keeps

Status: accepted (2026-12-17, decisions from jbromberg's grilling the same day and 2026-12-18).

## Context

Many parts of the tool change the same records: the device page, Audit fixes, bulk actions, Rollover, Import, Undo and the nightly copies. Each was built in its own ticket, and a rule that one of them keeps and another forgets is a bug that is hard to see. This record lists, in one place, the rules every one of them must keep, so code, tests and reviews can check against one list. Terms are as in [`CONTEXT.md`](../../CONTEXT.md).

## Decision

Every path that changes the master record keeps every rule below. A path that cannot keep one refuses the change and says why. Tests check the rules per path, not only per feature. When a rule changes, it changes here first.

### Records and keys

1. **One record of assignment.** The master record is the only record of who has which device. It changes only through the web page; nobody edits its tabs by hand.
2. **Serial is the key.** Every device has a serial, unique across inventory and deleted devices together. Devices are matched across GAdmin, PDQ and Meraki by serial only.
3. **Users are keyed by email and come only from the nightly copy.** A user is known by their email; a second ID, name, grade and school come from GAdmin and IIQ and are kept with the system they came from. Nothing else writes People: a students or staff file is only compared with People (T53), and its differences are fixed in GAdmin or IIQ.
4. **One assigned user at most.** A device has zero or one assigned user. A user may have several devices.
5. **Only current users are assigned.** A device can be assigned only to someone in People. A former user cannot be assigned anything; a device still assigned to one is an Audit finding.
6. **Required fields.** Every device in inventory has a school and a device role. A kiosk, equipment and a desktop also have a room. Add, Edit, Change role, Import and bulk actions refuse a device without them.

### Deleted devices (jbromberg, 2026-12-17)

7. **Deleted means unassigned and nowhere.** A deleted device has no assigned user, no room or location and no loaner/station number (the number is free for a replacement at once). What it had before stays only in history: its Log entries and the last-known line saved when it was deleted. Search and the device page show it as "Last assigned to …" from history, and a search for that person still finds it.
8. **Nothing assigns a deleted device.** No path (device page, Audit fix, bulk action, Import, Undo of an older transaction, swap) may give a deleted device a user, a room or a loaner/station number. Such a change is refused with a message saying the device is deleted.
9. **Undelete brings it back bare.** Undelete (any technician) returns a device to inventory at the school it had, as a Spare, with no user, room or number. Undo of a delete does the same. An import may undelete a serial only when an admin ticks it on the review page (unticked by default).
10. **Rows leave Deleted devices only by Undelete.** Archives copy the tab; Remove old Log rows never touches it.
11. **Deleting blanks, then deprovisions.** Deleting a Chromebook first blanks its GAdmin annotated user, annotated location and Asset ID, then deprovisions it.

### GAdmin, PDQ and Meraki

12. **One tool account writes GAdmin.** Every GAdmin change is made by the tool account; the Log names the technician who asked for it.
13. **GAdmin holds copies.** The GAdmin OU, annotated user, annotated location, Asset ID and notes are written from the master record. A change made by hand in GAdmin is an outside change: flagged, never reverted on its own.
14. **PDQ and Meraki are read-only.**

### Changes, history and undo

15. **Every change is a logged transaction.** One action is one transaction, one Log entry per field changed, naming the technician and the user it was about.
16. **The Log is append-only.** Entries are never rewritten. Only an admin's Remove old Log rows deletes them: rows older than N years (default 10), after a copy of the whole master record, never automatic, no Undo.
17. **Undo reverses a transaction and is one itself.** It skips any field changed since, and it may not break another rule (an Undo that would assign a deleted device skips that device and says so).
18. **Bulk actions are previewed.** Admins only; a preview lists every device before anything changes; one transaction with one Undo (runs over 300 devices go in parts, each its own Undo); a copy of the whole master record before and after by default.
19. **Fixes need a technician.** A suggested fix changes nothing until a technician accepts it.
20. **Swaps follow the apparent user.** A swap is suggested from active days, never from the latest user alone. Two people make a simple swap, three a triangle; four or more get one wrong-device finding each.

### People who leave

21. **History keeps names.** A person who leaves the user list moves to Former users; every email-to-name lookup asks People, then Former users. History is never rewritten to stamp names.

### Search and lists

22. **Search hides nothing the filters allow.** The main results are every match the filters allow. Matches the filters leave out, then deleted devices, follow in greyed groups once the main results have loaded.

### Copies and privacy

23. **An archive is a whole copy.** An archive copies every tab of the master record. The yearly Aug 1 copy is never deleted by the tool.
24. **Identity-free by default.** Debug logs and error messages hold no email, name or student or staff number; AI-safe exports carry person tokens instead.
25. **Nothing real in the repo.** District values live in the District settings of the master record or in the gitignored `real-data/`; a test fails if a tracked file holds one.

### Imports (jbromberg, 2026-12-17/18)

26. **Four import types, each with a sample.** Devices, device assignments, students and staff. Each has a sample file offered as a download on the Import page and kept in the `tech-inventory-imports` Drive folder (setup puts it back if it is missing).
27. **A students or staff file changes nothing.** It is compared with People; the review lists who is missing from Google, who is missing from the file, and grade, school or ID differences, with Export to CSV.
28. **Nothing is imported until the review is clear.** The review page shows every row and every conflict. Each problem row is fixed on the page or explicitly skipped before Import runs; nothing is skipped silently.
29. **An imported file moves to `tech-inventory-imports/imported/`,** renamed with the date, type and technician; the page and the Log name the file and where it went.
30. **Device-assignment rows may start with an action:** `assign` (the default when blank: only when the device has no user and the user has no device, otherwise a conflict), `replace` (the user's other devices become spares), `add` (the user keeps their other devices), `unassign` (the device becomes a spare; the user may be blank) or `skip`.
31. **A row names its user by email, by student number or staff ID, or both.** When they point to different people, or the file's name or grade differs from People, the review shows file and People side by side and the admin picks the person or skips. People is never changed.
32. **Conflicts the review resolves:** a serial not in the record (add it, asking for its school, or skip); a serial in Deleted devices (one group, tick to undelete, unticked by default); a former user (cannot be assigned: skip or pick another person); a suspended account (warning: assign anyway or skip); one serial on two rows (keep one); a loaner, lab station or kiosk (confirm it becomes a personal device and frees its number, or skip). One user on several rows is allowed (rule 4); each extra device asks unless its action is `add`.

### Technicians' own settings (jbromberg, 2026-12-18)

33. **Each technician's settings live in the `Tech_Prefs` tab** of the master record: school, device group, column order, sort, filters and last search. They follow the technician to any browser. Archives copy the tab.
34. **Picking a school clears every column filter** on Search (all device groups), Audit and Log. Column order and sort stay.
35. **The Search tab always opens the Search page,** with the last search kept; a late server answer never reopens a device or user page.
36. **Hidden Audit findings are shared.** A hide is the team's; the Hidden list shows who hid it and when, and anyone can unhide.

## Consequences

- Every new path (a fix, a bulk action, an import type) needs a test per rule it could break, above all rules 5–9 and 17.
- Tickets T49 to T55 build rules 7 to 11 and 26 to 36; T56 checks every workflow against this list.
