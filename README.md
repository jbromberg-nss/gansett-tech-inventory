# ’Gansett Tech Inventory

A school district's record of every device and who has it, for every school and every kind of device. The record is one Google Sheet, and the only way to change it is an Apps Script web page that technicians sign in to with their Google accounts. The page finds a device in one search, keeps Google Admin (GAdmin) in step with the record, checks the whole fleet for mistakes and suggests the fix, does bulk changes and the summer rollover with a preview and one Undo, and logs every change.

It is built and tested only on made-up data: F1 drivers as students, F1 team principals and race engineers as staff.

## Screenshots

Every picture is the real page running on that made-up data.

**Search.** One box finds a device by serial, user, student number, loaner or station number, or hostname. Matches that the school or device-group buttons leave out sit greyed in a "Filtered out" group below, and deleted devices in a "Deleted" group. A small square on a row is an open Audit finding about that device.

![Search for "pro 14" at NPS, Laptops: two devices with Audit marks, then a greyed Filtered out (3) group of CO and NES laptops and a Deleted (3) group with who had each one, when it was deleted and why](docs/screenshots/search-with-filtered-out.png)

**Audit marks.** Each square is one open finding, in the Audit's own glyph and colour: orange for Fix, yellow for Check, grey for Info. Hover for the finding, click to open it in the Audit.

![Search for "room 204" listing eleven Chromebooks, eight of them with orange, yellow or grey squares such as OU, a swap arrow, @, and 30 days idle; one user shows as former](docs/screenshots/search-with-audit-flags.png)

**A device.** Three columns: the master record and 30 days of use, what Google Admin says now (a tick where it already matches), and that device's own Log with an Undo on each change.

![Device page for FXVM0SD: the master record and a Usage strip, the GAdmin card with ticks, and a Log card listing a room change and a notes change, each with Undo](docs/screenshots/device-page-with-history.png)

**A former user.** Someone who has left the user list still shows by name, as "(former)", so history keeps reading. A banner says who changed the device a few minutes ago.

![Device page whose assigned user, recent user and apparent user all show as "Zsolt Baumgartner (former)", under a banner reading Andrea Stella changed this device 6 min ago](docs/screenshots/device-page-former-user.png)

**Gaps and mismatches.** A kiosk with no room shows "Needed", and Google Admin fields that do not match the record show "differs". The Audit tab lists every finding, and its box finds them by serial.

![Device page for kiosk FX78UXDFU1J3: the Room row says Needed, and the GAdmin card marks Annotated location and Asset ID as differs](docs/screenshots/device-page-flags.png)

**Audit.** Findings in a table with a suggested fix for each: a student with no device, devices missing the tool's Google Admin fields, a triangle swap, a replaced lab station, a spare that PDQ still lists.

![Audit tab at NPS listing five Fix findings, each with a Details button, an orange suggested-fix button and a Hide button](docs/screenshots/audit-findings-and-fixes.png)

**Bulk actions.** Build a selection, choose one change, preview it, then run it as one Log entry.

![Management, Bulk actions, with eight NPS spares selected, Change room to B12 chosen and a preview reading 8 to change with a Run on 8 devices button](docs/screenshots/bulk-action-preview.png)

**Import.** Pick a CSV from the imports folder, see what is new before anything is written.

![Management, Import, showing a CSV with two new devices and an Import 2 devices button](docs/screenshots/import-preview.png)

**Log.** Every change, who made it and to which device, with Undo.

![Log tab listing three deletes, an assignment and note and room edits, with time, technician, action, field count and Undo buttons](docs/screenshots/log-with-undo.png)

**Status.** The Google Admin writes switch, how big the Log is and how much of Google's cell limit the whole record uses, and when each nightly copy last ran.

![Management, Status, with Google Admin writes On, the master record size line and the list of nightly copies with Run now buttons](docs/screenshots/management-status.png)

**Remove old Log rows.** An admin-only, never automatic clean-up that copies the whole record first.

![Management, Archive, with a confirmation reading Remove 4 Log rows and a Copy, then remove 4 rows button](docs/screenshots/remove-old-log-rows.png)

## What it does

### Finding devices
- **Search** by serial (or part of one), user name or email, student number, loaner or station number (`L7`, `S12`) or PDQ hostname. Narrow by school and by Laptops, Desktops, Kiosks or Equipment.
- **Device page**: the master record, what Google Admin says now, that device's Log, and, when Meraki is connected, the access point or switch port it was last seen on and its current internal IP.
- **Audit marks on Search**: each result row shows a small square for every open Audit finding about that device, with the Audit's own glyph and colour for its level (orange Fix, yellow Check, grey Info). Hover for the finding; click to open the Audit searched for that device. A check an admin turned off, a hidden finding (for good, for 30 days or for one person) and the school-wide lists (annotate, past auto update, a model with no date) mark nothing. The marks load in the background after the results, so they appear a moment later.
- The device page marks a missing room as **Needed** and any Google Admin field that does not match the record as **differs**. Every finding for a device, person or serial is on the Audit tab, whose box takes a name, email, serial, number or words.
- **User page**: a person's devices, with assign another, swap out and unassign.
- **Shelf check**: scan a shelf of serials; each device in inventory gets a "seen" entry in the Log and nothing else changes.
- Deleted devices show in their own group, and a search for a former user's name finds their devices.

### Keeping the record right
- Every device has a **school** and a **role**: assigned, library loaner, repair loaner, sub loaner, staff loaner, spare, lab station, kiosk, server or equipment. Kiosks, equipment and desktops also need a **room**.
- Assign, unassign, reassign, swap two devices, swap out a broken one, send for repair and back, change a role or its loaner or station number, edit the room, MAC address, warranty end date and notes.
- **Delete** with a reason (lost, broken, e-waste or other). The device is deprovisioned in Google Admin, and its record moves to a Deleted devices tab with who deleted it, when, why, and what Google Admin and PDQ last said. **Undelete** puts it back. Deleting a broken or e-waste device that is still under warranty asks first.
- Warranty end dates come from Dell: a check on each device, and a weekly check of every Dell.
- Models: a Chromebook's auto update end comes from Google Admin each night; Audit lists devices past it.

### Audit and fixes
- **56 checks** run over the record, Google Admin, PDQ, Meraki and the nightly copies. Examples: students swapped onto each other's devices (two people, or three in a triangle), a student on someone else's device, a student with no device, a device assigned to a deactivated account, a device in the wrong class-year OU, a replaced lab station whose number should move, a spare that is still listed in PDQ, a device missing a school, role or room, a Chromebook past its auto update end, a repair past its due date.
- Each finding comes with a **suggested fix**, applied only when a technician accepts it with a key press or a button. Changes made by hand in Google Admin are flagged and never reverted automatically.
- Findings can be **hidden** (for good, for 30 days, or for one person) and unhidden. An admin turns each check on or off and sets how it ranks in Management → Audit flags.

### Bulk work and import (admins)
- **Bulk actions**: build a selection from grade, school and role buttons or pasted serials, then Unassign, Change school, Change role, Change room, Delete, or Write the record to Google Admin. The preview shows every device before anything changes. A run is one Log entry with one Undo (selections over 300 devices run in several parts, each with its own Undo).
- **Import**: pick a CSV from the imports folder, choose a file, or paste one. The preview sorts the rows into new, already in the record and problem rows; serials already in the record are skipped. One Log entry, one Undo.
- **Rollover**: the summer run for every school at once. Grades advance, each school's outgoing class leaves and its incoming class arrives, with a preview first.
- Whole-record archive copies are made around each of these by default.

### History and undo
- The **Log** holds one entry per field change, grouped into transactions, naming the technician and the person. One search box finds either. It can be exported to CSV.
- **Undo** reverses a whole transaction or one device's part of it. It skips any field changed since and is logged as a transaction of its own.
- Log entries are never rewritten. The one way they go is an admin's **Remove old Log rows**: rows older than N years (10 by default), after a whole-record copy, never automatic, with no Undo.
- **Archive**: an unedited copy of the whole master record, on a schedule an admin sets (daily, weekly, monthly), every Aug 1 for the school year that just ended (kept for good), and around bulk actions.
- **Status** shows the Log's size and the share of Google's 20 million cell limit the record uses, amber from 50% and red from 80%.

### People and former users
- Nobody types people in. Names, emails, student numbers or staff IDs, grades and schools are copied each night from Google Admin and IIQ, both read-only.
- A person who disappears from a complete, believable read of Google Admin moves to a Former users tab and shows as "Jane Doe (former)" everywhere a name appears: devices, deleted devices, the Log, Audit, search and exports. A failed read, an empty read, or one missing more than a quarter of everyone moves nobody.
- Their devices stay findable by name, and Audit flags a device still assigned to someone who left.

### Access and roles
- Technicians sign in with their district Google account and are added by an admin, each with home schools; Audit opens filtered to them.
- **Admins** also get the Management tab: Status, Technicians, Import, Bulk actions, Rollover, Audit flags, Models, District settings, Archive and Exports.
- Exports (Devices, Deleted devices, Users, Former users, Technicians, Models, Log) come as full files with names, which only admins may download unless an admin changes that, or as AI-safe files with hashed names and emails, which every technician can use.

### Safety and privacy
- The Sheet is the only record, and nobody edits its tabs by hand.
- One **tool account** makes every Google Admin change, and the Log names the technician who asked for it. An admin can turn Google Admin writes off: technicians keep working, and the Google Admin half waits.
- PDQ, Meraki and IIQ are read-only.
- Logs and error messages carry no names, emails or ID numbers, only devices and person tokens like `S33-K7QF4`. A test fails if anything logged or thrown names a person.
- A test fails if any file git would publish holds a value from the district's own data (see Privacy below).

### How data flows
- **The Sheet** (the master record) holds who has which device, each device's school, role, number, room and notes, the Log and the Deleted and Former users tabs.
- **The web page** (Apps Script) is the only way in. It writes the record, then writes the matching Google Admin fields: OU, annotated user, annotated location, Asset ID, and notes with a short history of the latest changes.
- **Nightly copies** bring in Google Admin devices, PDQ devices, users (Google Admin and IIQ) and, if connected, Meraki. Audit and the device pages read these copies; a copy that fails or goes stale is flagged.

## How it is built and tested

- The rules are **pure functions** on plain data, with no Apps Script services, no I/O and no clock, in `Core` and `Plan` (tests load them into an empty context to prove it). The other modules under [`app/apps-script/`](app/apps-script/) (Audit, Bulk, Import, Rollover, Archive and the rest) and thin services do the reading and writing.
- It is built and tested only against **fakes** of Google Admin, PDQ, Meraki, IIQ and Dell, and the synthetic [`fixtures/`](fixtures/) ([why](docs/adr/0003-built-and-tested-against-fakes.md)).
- `node app/test/run.js` runs **287 checks across 27 files**. It needs no npm packages.
- A **browser self-test** clicks through the real page in headless Chrome against a local preview server that serves the real `Index.html` on the fakes: **51 steps**, from search and undo to Audit fixes, bulk runs and Management.

## Set up and run

- [`app/README.md`](app/README.md): run the tests and the preview, folder layout, settings.
- [`app/SETUP.md`](app/SETUP.md): a test copy, then a real copy, in Google.
- [`docs/changing-the-live-app-without-real-data.html`](docs/changing-the-live-app-without-real-data.html): how the built version is laid out in Google, and how changes reach it without real data.
- [`docs/google-drive-files.html`](docs/google-drive-files.html): every Google Drive file the tool keeps, real copy and test copy.

## Where things are

| What | Where |
|---|---|
| Glossary | [`CONTEXT.md`](CONTEXT.md) |
| Decisions | [`docs/adr/`](docs/adr/) |
| Test data | [`fixtures/`](fixtures/) (synthetic only) |
| Screenshots | [`docs/screenshots/`](docs/screenshots/), made as [`app/README.md`](app/README.md) describes |

## Privacy

No real student or staff data is ever read by an AI or committed here. The tool is built and tested on synthetic data: F1 drivers as students, F1 team principals and race engineers as staff. `.gitignore` blocks every CSV and spreadsheet outside `fixtures/`.

**District values stay out of the code.** What differs from one district to the next lives in data, with a sample committed here:

| | Where the real values live | What the repo carries |
|---|---|---|
| The tool's own settings (email domain, digits of student numbers and staff IDs) | The **District** tab of the master record, filled from Management → District | Sample values, used while the tab is empty (demo, tests, a fresh copy) |
| Fake GAdmin, PDQ, Meraki and IIQ data with the district's own flavour (AD domain, Wi-Fi names, OU names) | `real-data/district.json` and `real-data/fixtures/` on the maintainer's computer (gitignored); the preview and the test copy use them when they exist | `fixtures/district.sample.json` and the sample fixtures built from it |

A test (`app/test/district.test.js`, last one) fails if any file git would publish holds a value from `real-data/`, or a pattern listed in `real-data/never-public.txt`.

## License

[MIT](LICENSE). Use it, change it, share it; there is no warranty.
