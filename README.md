# ’Gansett Tech Inventory

A school district's record of every device and who has it, for every school and every kind of device. The record is one Google Sheet, and the only way to change it is an Apps Script web page that technicians sign in to with their Google accounts. The page finds a device in one search, keeps Google Admin (GAdmin) in step with the record, checks the whole fleet for mistakes and suggests the fix, does bulk changes with a preview and one Undo, walks an admin through the summer class-year OU changes as a checklist, and logs every change.

It is built and tested only on made-up data: F1 drivers as students, F1 team principals and race engineers as staff.

## Screenshots

Every picture is the real page running on that made-up data.

**Search.** One box finds a device by serial, user, student number, loaner or station number, or hostname. Matches that the school, device-group or column filters leave out sit greyed in a "Filtered out" group below, and deleted devices in a "Deleted" group. A small square on a row is an open Audit finding about that device.

![Search for "pro 14" at NPS, Laptops: two devices with Audit marks, then a greyed Filtered out (3) group of CO and NES laptops and a Deleted (3) group with who last had each one, when it was deleted and why](docs/screenshots/search-with-filtered-out.png)

**Audit marks.** Each square is one open finding, in the Audit's own glyph and colour: orange for Fix, yellow for Check, grey for Info. Hover for the finding, click to open it in the Audit.

![Search for "cart 204" listing ten Chromebooks, seven of them with orange, yellow or grey squares: OU, a swap arrow, not-equal, @ with a grey 20 for twenty idle days, an arrow and zz; one user shows as former](docs/screenshots/search-with-audit-flags.png)

**A device.** Three columns: the master record and 30 days of use, what Google Admin says now (a tick where it already matches, a note where it differs or is empty), and that device's own Log with an Undo on each change.

![Device page for FXVM0SD: the master record (its Room row says an assigned device has no room) and a Usage strip, the Google Admin card with ticks and two notes that a field differs or is empty, and a Log card listing a warranty end change and a notes change, each with Undo](docs/screenshots/device-page-with-history.png)

**A former user.** Someone who has left the user list still shows by name, as "(former)", so history keeps reading. A banner says who changed the device, and when.

![Device page whose assigned user, recent user and apparent user all show as "Zsolt Baumgartner (former)", under a banner reading Andrea Stella changed this device just now](docs/screenshots/device-page-former-user.png)

**Gaps and mismatches.** A kiosk with no room shows "Needed", and Google Admin fields that do not match the record show "differs". The Audit tab lists every finding, and its box finds them by serial.

![Device page for kiosk FX78UXDFU1J3: the Room row says Needed, and the Google Admin card marks Annotated location and Asset ID as differs](docs/screenshots/device-page-flags.png)

**Audit.** Findings in a table with a suggested fix for each. The picture shows four of them: a student with no device, a triangle swap, a simple swap and a spare that PDQ still lists (others are devices missing the tool's Google Admin fields, a replaced lab station and more). Each finding shows its evidence and one small card for every device in it (model, serial, assigned user, who really uses it, last active).

![Audit tab at NPS listing three Fix findings and one Check finding, each with its evidence lines, a card for every device in it, an orange suggested-fix button and a Hide button](docs/screenshots/audit-findings-and-fixes.png)

**Saving a change.** A change on a device page waits 10 seconds in a strip under the header (7 on an Audit fix), and "Click to undo" takes it back before anything is written. Then the strip says "Saving…" and the Log gets the entry with its own Undo.

![The change strip under the header: FXVM0SD: Unassigned. Saves in 3 s unless you undo it, a meter nearly full and a Click to undo button](docs/screenshots/change-strip-saving.png)

**Bulk actions.** Build a selection, choose one change, preview it, then run it as one Log entry.

![Management, Bulk actions, with four NHS spares selected, Change room to B12 chosen and a preview reading 4 to change with a Run on 4 devices button](docs/screenshots/bulk-action-preview.png)

**Import.** Four steps: pick what to import, pick the file, review what will happen, then import. Nothing is written until the last step.

![Management, Import, at the Review step: a CSV with two new devices and the tick “Also write these to Google Admin” left off, above an Import 2 devices button](docs/screenshots/import-preview.png)

**Rooms.** An admin can keep a list of rooms for each school. Once a school has one, a technician picks a room from it and a room that is not on it is refused; a school with no list keeps free text.

![Management, Rooms, at NPS: seven rooms on the list, each with its device count and a Take off the list button, and the Save, Discard and History bar below](docs/screenshots/management-rooms.png)

**Log.** Every change, who made it and to which device, with Undo.

![Log tab listing three deletes, an assignment, two notes edits, a warranty end edit and four old room edits from 2012, with time, technician, action, the fields changed and Undo buttons](docs/screenshots/log-with-undo.png)

**Status.** The Google Admin writes switch, what is waiting for Google Admin, how big the Log is and how much of Google's cell limit the whole record uses, and when each nightly copy last ran.

![Management, Status, with Google Admin writes On, the Waiting for Google Admin line, the master record size line and the list of nightly copies with Run now buttons](docs/screenshots/management-status.png)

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
- Every device has a **school** and a **role**: assigned, library loaner, repair loaner, sub loaner, staff loaner, spare, lab station, kiosk, server or equipment. Kiosks and equipment also need a **room**, and so does a desktop nobody has; an assigned device has none.
- Assign, unassign, reassign, swap two devices, swap out a broken one, change a role or its loaner or station number, edit the room, MAC address, warranty end date and notes.
- Every assign path asks the same questions (suspended account, student at another school, loaner becoming personal; staff also asked about their old device); any technician can refresh the user list from a picker; Add shows what Google Admin already holds before it writes; a new staff laptop is added and assigned in one step.
- Every question is asked and answered before the page's "Click to undo" wait (10 seconds on a device page, 7 on an Audit fix), never after it, and nothing is written while one is open.
- **Delete** with a reason (lost, broken, e-waste or other). The device is deprovisioned in Google Admin, and its record moves to a Deleted devices tab with who deleted it, when, why, and what Google Admin and PDQ last said. **Undelete** puts it back. Deleting a broken or e-waste device that is still under warranty asks first, on every path (device page, Audit fix, Bulk), and the Log records the "Delete anyway". Google Admin is blanked first and then deprovisioned. If it refuses the blank, the device is deprovisioned anyway and the Log notes what was left on it; **Retry Google Admin** runs both steps again on a deleted device. Audit offers "Collected: unassign" and "Not returned: delete as lost" for a leaver's or missing account's device. Deleting a student's broken or e-waste device also offers a replacement (a free repair loaner or spare at the school), in the same step. There is no "in repair" state: a repair is an IIQ ticket, and a loaner given to someone becomes their own device.
- Warranty end dates come from Dell: a check on each device, and a weekly check of every Dell.
- Models: a Chromebook's auto update end comes from Google Admin each night; Audit lists devices past it. ChromeOS Flex has none there, so an admin types it in Management → Models.

### Audit and fixes
- **62 checks** run over the record, Google Admin, PDQ, Meraki and the nightly copies. Examples: students swapped onto each other's devices (two people, or three in a triangle), a student on someone else's device, a student with no device, a device assigned to a suspended account, a device in the wrong class-year OU, numbers in a school's range that no device holds, a spare that is still listed in PDQ, a device missing a school, role or room, a Chromebook past its auto update end.
- Each finding comes with a **suggested fix**, applied only when a technician accepts it with a key press or a button. Changes made by hand in Google Admin are flagged and never reverted automatically.
- Findings can be **hidden** (for good, for 30 days, or for one person) and unhidden. An admin turns each check on or off and sets how it ranks in Management → Audit flags.

### Bulk work and import (admins)
- **Bulk actions**: build a selection from grade, school and role buttons or pasted serials, then Unassign, Change school, Change role, Change room, Delete, or Write the record to Google Admin. The preview shows every device before anything changes. A run is one Log entry with one Undo (selections over 300 devices run in several parts, each with its own Undo; 100 for Write the record to Google Admin).
- **Import**: four kinds of file: devices, device assignments, students and staff. Pick a file from the imports folder (CSV, TSV, text, a Google Sheet or an Excel file), choose one, or paste one. The review lists every row and runs only when each problem row is fixed or skipped. One Log entry, one Undo. A students or staff file is only compared with the user list and changes nothing.
- **Rollover**: the summer checklist, one set of six steps for each school: the incoming class has its OU, moved-up classes sit at their new school, Advance grades, devices of the leaving classes become spares, the graduated class is cleared, graduated accounts are suspended. It reads the class-year OUs from Google Admin and says what it expects; for each step an admin picks Done, I'll handle this by hand, or Skip this year. The tool creates no OU and suspends no account. Two steps write, after the quiet window, with a preview, a whole-record copy around the run by default and an Undo: Advance grades (the grade in Google Admin's annotated user and location) and the spares. Devices that follow one student to another school move through the Audit's batch fix.
- **School calendar** (any technician; step 0 of the checklist): load the district's school year from a file ([format](docs/school-calendar-format.md), [prompt that makes it](docs/school-calendar-prompt.md)). Audit then counts school days, and the quiet summer window follows the calendar.
- Whole-record archive copies are made around a bulk action and an import by default.

### History and undo
- The **Log** holds one entry per field change, grouped into transactions, naming the technician and the person. One search box finds either. It can be exported to CSV.
- **Undo** reverses a whole transaction or one device's part of it, and is logged as a transaction of its own. It leaves alone any field changed since. When putting something back would break a rule (a person who left, a number or room, a deleted device, a school that is gone) it refuses the whole Undo and lists every reason with what to fix first; it also waits while a Google Admin write of that transaction is still queued. Undoing an Add takes the device out of the record only and leaves Google Admin alone.
- On a long Log (10,000 rows or more), Audit, the device and person pages and Undo read a summary of the Log, kept in two extra tabs, plus the rows added since, not the whole Log. The answers are the same, and a summary that no longer fits the Log is ignored and built again.
- Log entries are never rewritten. The one way they go is an admin's **Remove old Log rows**: rows older than N years (6 by default), after a whole-record copy, never automatic, with no Undo.
- **Archive**: an unedited copy of the whole master record, on a schedule an admin sets (daily, weekly, monthly), every Aug 1 for the school year that just ended (kept for good), and around bulk actions.
- **Status** shows the Log's size and the share of Google's 20 million cell limit the record uses, amber from 50% and red from 80%.

### People and former users
- Nobody types people in. Names, emails, student numbers or staff IDs, grades and schools are copied each night from Google Admin and IIQ, both read-only. The one exception is a **manual user**, a person with no district email, whom a technician adds from the person picker and an admin can remove.
- A person who disappears from a complete, believable read of Google Admin moves to a Former users tab and shows as "Jane Doe (former)" everywhere a name appears: devices, deleted devices, the Log, Audit, search and exports. A failed read, an empty read, or one missing more than a quarter of everyone moves nobody.
- Their devices stay findable by name, and Audit flags a device still assigned to someone who left.
- A technician can set a **flag** on a student (out-of-district is the first; an admin keeps the list in Management → District) and a one-line note. A flagged student shows a chip, and Search and Audit can filter by flag. A flag changes no Audit check.

### Access and roles
- Technicians sign in with their district Google account and are added by an admin, each with home schools; Audit opens filtered to them.
- **Admins** also get the Management tab: Status, District, Schools, Rooms, Audit flags, Models, Bulk actions, Rollover, Technicians, Archive, Import and Exports.
- Exports (Devices, Deleted devices, Users, Former users, Student flags, Technicians, Models, Log) are downloaded or saved in a Drive folder outside the data folder. A full file has names and emails: every technician may export one unless an admin limits that to admins. An **AI-safe** file keeps only coded columns (hashes in place of names, emails and numbers, dates, models, schools, roles); anything a person typed shows only as its shape, such as `<text 38 chars: 26 letters, 6 digits, 5 spaces>`. Every technician may export an AI-safe file.

### Safety and privacy
- The Sheet is the only record, and nobody edits its tabs by hand.
- One **tool account** makes every Google Admin change, and the Log names the technician who asked for it. An admin can turn Google Admin writes off: technicians keep working, and the Google Admin half waits.
- A technician's account has an hourly ceiling: more than 2,000 saves or 20,000 Log rows in one hour pauses saving for that account until the next hour, so a stuck page cannot flood the Log. Reading goes on, and admin tools and timed jobs are not counted.
- A page left open across a new version says so once ("A new version is out. Reload the page.") and asks before it drops anything typed.
- PDQ, Meraki and IIQ are read-only.
- Logs and error messages carry no names, emails or ID numbers, only devices and person tokens like `S33-K7QF4`. A test fails if anything logged or thrown names a person.
- A test fails if any file git would publish holds a value from the district's own data (see Privacy below).

### How data flows
- **The Sheet** (the master record) holds who has which device, each device's school, role, number, room and notes, the Log and the Deleted and Former users tabs.
- **The web page** (Apps Script) is the only way in. It writes the record, then only the Google Admin fields that change touches (OU, annotated user, annotated location, Asset ID, notes): editing a note writes the notes and nothing else, so a value someone typed by hand in another field stays until its Audit finding is settled. Every change adds one line to the notes' short history. A change to many devices (25 by default) is saved at once and Google Admin catches up in the background.
- **Nightly copies** bring in Google Admin devices, PDQ devices, users (Google Admin and IIQ) and, if connected, Meraki. Audit and the device pages read these copies; a copy that fails or goes stale is flagged.

## How it is built and tested

- The rules are **pure functions** on plain data, with no Apps Script services, no I/O and no clock, in `Core` and `Plan` (tests load them into an empty context to prove it). The other modules under [`app/apps-script/`](app/apps-script/) (Audit, Bulk, Import, Rollover, Archive and the rest) and thin services do the reading and writing.
- It is built and tested only against **fakes** of Google Admin, PDQ, Meraki, IIQ and Dell, and the synthetic [`fixtures/`](fixtures/) ([why](docs/adr/0003-built-and-tested-against-fakes.md)).
- `node app/test/run.js` runs **1725 checks across 218 files**. It needs no npm packages.
- A **browser self-test** clicks through the real page in headless Chrome against a local preview server that serves the real `Index.html` on the fakes: **147 steps**, from search and undo to Audit fixes, bulk runs and Management.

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

A test (`app/test/district.test.js`) fails if any file git would publish holds a value from `real-data/`, or a pattern listed in `real-data/never-public.txt`. `scripts/check-history.js` does the same for every commit a push would add ([how](app/README.md#pre-push-check-no-real-district-value-in-what-a-push-publishes)).

## License

[MIT](LICENSE). Use it, change it, share it; there is no warranty.
