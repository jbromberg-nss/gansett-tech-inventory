# ’Gansett Tech Inventory

The district's record of every device and who has it. It lives in one Google Sheet and changes only through the tool's web page. These terms are the shared language of the wayfinder map, the code and the page. Decisions are in [`docs/adr/`](docs/adr/). Every example is synthetic: students are F1 drivers, and staff are F1 team principals and race engineers.

**Seeded 2026-12-09** from the IIQ Sync Project glossary (`U:\Projects\Gansett-Tech-Inventory\old-attempts\IIQ Sync Project\CONTEXT.md`), the design this replaces. A term marked *(carried over)* keeps that meaning until a ticket changes it. When a term settles or changes, update it here in the same session.

**Name the system on every field** *(carried over)*. Many facts sit in a field in more than one system, so always say which one you mean: "GAdmin Asset ID", "PDQ hostname", "the master record's assigned person".

**The name**: ’Gansett is short for Narragansett, so it takes the apostrophe (’Gansett Tech Inventory) everywhere people see it: the page, its title, messages, and anything written for the district. Folder, repo, file and code names stay plain `Gansett`. *Decided 2026-12-10 in T09.*

## Systems

**Master record**:
The tool's Google Sheet. It is the only record of which person has which device, for every school and every device. Techs change it only through the web page; nobody edits its tabs by hand.
_Avoid_: database, the spreadsheet (on its own), system of record (IIQ's old role)

**Web page**:
The Apps Script web app over the master record, and the only way in. It has four tabs: Search, Audit, Management and Log.
_Avoid_: sidebar, front end, portal

**GAdmin**:
Google Admin's device and user records: GAdmin OU, the GAdmin annotated fields (user, location, Asset ID), GAdmin notes and GAdmin recent users. The tool reads and writes them directly.
_Avoid_: Google Admin (in prose), the console, "Google" on its own when you mean device records

**Tool account**:
The one Google account the web page runs as. It holds a limited GAdmin role and makes every GAdmin change. The Log names the tech who asked for each change.
_Avoid_: service account (unless it turns out to be one), bot, admin account

**PDQ**:
PDQ Connect, read-only: the source of serial, hostname, model and current or last user for Windows devices, which have no GAdmin device record.
_Avoid_: PDQ Deploy

**Meraki**:
The district's network dashboard, read-only and optional: where a device was last seen on the network (access point or switch port) and its current internal IP.
_Avoid_: Wi-Fi logs

**IIQ**:
Incident IQ. It keeps help-desk tickets, and the tool reads its user records each night, read-only, for each person's student number or staff ID, grade and school. It no longer records who has which device.
_Avoid_: system of record, asset system

**Library Loaner Ledger (LLL)** *(carried over)*:
jbromberg's web app and Sheet that record library loans, and only library loans. It names borrowers only by student number.
_Avoid_: loaner ledger, checkout sheet

## Technicians

**Technician**:
Someone who signs in to the web page with their district Google account and is listed on the Management tab. Each tech has home schools, and the Audit tab opens filtered to them. Written out as "technician" everywhere people see it (decided 2026-12-10, T09 round 30); "tech" is fine in code.
_Avoid_: tech (in anything people see), user (that means a student or staff account), operator (the IIQ Sync name)

**Admin**:
A tech who may also open the Management tab: rules, rollover, and the list of techs and their schools.
_Avoid_: super admin (Google's role)

## People and assignment

**User**:
A student or staff member a device can be assigned to, known by their email *(carried over)*. Each person also has a second ID (student number, or staff ID for staff), a name (their Google account's), a grade and a school, each kept with the system it came from. Nobody types people in; they are copied each night from GAdmin and IIQ. A students or staff import only compares a file with them and changes nothing (ADR-0005 rule 27).
_Avoid_: person (in anything people see; decided 2026-12-10, T09 round 30: "Assigned user", "User's name"), account. "person" is fine in code.

**Former users**:
People who have left the user list, kept by name so history still reads as history. The tab `Former_People` holds one row each: email, first and last name, role, school, grade and the day they were first noticed gone (no second ID; it is only for names). The nightly People copy writes it: a person already in People whom a whole, believable read of Google Admin no longer lists moves to Former_People and leaves People. A failed read, an empty read, or one that is missing more than a quarter of everyone moves nobody and says so in the People copy's status on Management → Status; they stay in People until a normal night. A person who comes back is found in People first, and their Former row stays; a Former row is never duplicated and keeps its first date. Every place that turns an email into a name (device owner, Log, Search results, Deleted devices, Audit, exports, the notes history written to Google Admin) asks one lookup: People, then Former_People. A former user shows as "Jane Doe (former)", with no link (they have no user page and cannot be assigned a device), and a Search for their name (or "former") finds their devices and deleted devices. An export of Former users follows the same full and AI-safe rules as Users: the AI-safe file has hashes, not names or emails, and a former user's name is scrubbed from the AI-safe Log like anyone's. A Former row goes only in Remove old Log rows, when no remaining Log row, device or deleted device names the person, so a name lives as long as the history that needs it. A device assigned to a former user is flagged by Audit as assigned to someone who left the user list.
_Avoid_: alumni, ex-users

**User role** *(carried over)*:
Whether a person is a student or staff. A student's email ends in their two-digit class year (`…33@nssk12.org` for the class of 2033).
_Avoid_: role (on its own)

**Assigned person**:
The person the master record says has a device. It is the only assignment of record. A device has at most one; a person may have several devices.
_Avoid_: IIQ owner (no longer kept), owner (on its own), holder

**GAdmin annotated user**:
GAdmin's free-text User field on a device: a copy of the assigned person, written by the tool as name, grade, ID and email (`Max Chilton (6) 999123 mchilton33@nssk12.org`, `Toto Wolff (Staff) 9001 twolff@nssk12.org`), and empty when nobody is assigned. If it holds the email of the admin who enrolled the device, it counts as unset *(carried over)*.
_Avoid_: annotated user (on its own), Google owner

**GAdmin annotated location**:
GAdmin's free-text Location field on a device, written by the tool. For an assigned device, the person's school and grade (`NPS (6th)`, `CO (Staff)`); otherwise the device's school and role (`NPS (Spare)`).
_Avoid_: location (on its own), room

**GAdmin notes**:
GAdmin's Notes field on a device, written by the tool: the device notes, a blank line, then `--- history ---` and the device's latest transactions, newest first.
_Avoid_: notes (on its own)

**Latest user** *(carried over)*:
The last person to sign in to a device, according to one usage source. One sign-in is enough, so a latest user who differs from the assigned person is not, by itself, a reason to suggest a swap.
_Avoid_: current user, last user, apparent user

**Apparent user** *(carried over)*:
The person who actually uses a device, judged from its active days. Swap suggestions are based on the apparent user, never on the latest user alone. Loaners use the latest user; lab stations and kiosks have none.
_Avoid_: de facto user (the old name), primary user, main user, real owner

**Usage evidence** *(carried over; its sources are open)*:
Dated records of who signed in to which device.
_Avoid_: logins, activity

**Active day** *(carried over)*:
A day on which a device was used, credited to that day's latest user. One day, one vote.

**Stray day** *(carried over)*:
An active day made by someone switching a device on without signing in, such as a battery check. It is credited to whoever signed in last.

**School day** *(carried over)*:
A weekday on which at least half of a school's assigned Chromebooks had an active day. Time limits in the audit count school days.

**Off-site** *(carried over)*:
Last seen off the district network. The tool keeps only the yes/no, never an address.

## Device identity and state

These carry over from the IIQ Sync glossary unchanged unless noted. "Every device" is now in scope at every school, so desktops, kiosks and displays are devices the master record holds.

**Serial**: the manufacturer's serial number, the one key that matches a device across GAdmin, PDQ and Meraki lookups. Every device in the master record has one. _Avoid_: matching on the GAdmin Asset ID or loaner/station number

**School**: one of NES, NPS, NHS, Central Office (CO) or OOD. A device's school is held in the master record; a person's school comes from IIQ. When a device's GAdmin OU, PDQ hostname or assigned person's school disagrees with the master record's, the master record holds until a tech settles it. _Avoid_: building, location

**OOD**: out-of-district: a student the district places at a school outside it. OOD is a school of its own. How the tool learns it and where OOD devices sit in GAdmin are still open.

**GAdmin OU**: the GAdmin organizational unit a Chromebook sits in. The tool writes it from the device's school, its device role and the assigned person's class year; a move made by hand in GAdmin is an outside change. *(Changed 2026-12-09: the IIQ Sync design read the device's state from the OU.)*

**Class-year OU**: `<school>/Students/<graduation year>`, shared by a student and their Chromebook.

**Class year**: a student's graduation year, fixed for their whole time in the district. **Grade**: their current grade level, which changes every summer. **Grade band**: K–4 NES, 5–8 NPS, 9–12 NHS.

**Transition Academy**: NHS students aged 18 to 21 taught at NPS; their Chromebooks live in `NPS/Students/Transition`.

**Loaner/station number**: a device's number within its role, held in the master record and copied to the GAdmin Asset ID field. At NPS: `S1`–`S24` lab stations, `L1`–`L25` library loaners, `R1`–`R25` repair loaners. Other schools' numbering is still open. _Avoid_: label, tag, asset ID (on its own)

**Asset type**: the kind of hardware (Chromebook, Windows laptop, desktop, Chromebox, display…), which follows from its model.

**Device role**: what a device is for: assigned, library loaner, repair loaner, sub loaner, staff loaner, spare, lab station, kiosk, server or equipment. Every device has a school and a role: neither can be left blank when a device is added, imported, edited or changed in bulk (T46). It is independent of asset type.

**Library loaner**, **Repair loaner**, **Borrower**, **Lab station**, **Kiosk**, **Sub loaner**, **Spare**: as in the IIQ Sync glossary.

**Staff laptop**: a Windows laptop for staff. Its school is held in the master record; the school its PDQ hostname starts with is a check.

**Room**: where a device that stays put (a kiosk, a display, a lab station) lives. Required for a kiosk, for equipment and for a desktop (a device PDQ reports a desktop chassis for; a laptop value such as Convertible wins), optional for everything else. Typed as free text for now; a list of rooms per school is a later item. Kept in the master record only (T46).

**Device notes**: a tech's free text about a device, kept in the master record and copied to the top of GAdmin notes. _Avoid_: comments

**Warranty end date**: the day a device's manufacturer warranty ends. Devices bought together share it, about 3 years after purchase. A broken device under warranty is repaired free, so deleting one prompts a warning.

**Deleting a device**: taking it out of inventory. The tool blanks the device's GAdmin annotated user, annotated location and Asset ID, deprovisions it in GAdmin and moves its record to the Deleted devices tab with no assigned user, no room and no loaner/station number (ADR-0005 rules 7-11; T49). Lost, broken beyond repair and e-waste are reasons for deleting, not states a device sits in. _Avoid_: deprovision (GAdmin's half of it), retire

**Deleted devices**: the tab `Deleted_Devices` of the master record, where a deleted device's record is kept with everything known about it: the whole record except its assigned user, room and loaner/station number, which a deleted device never has (they stay in the Log and the last-known line, and the page says "Last assigned to …"), when and why it was deleted, who deleted it, and what Google Admin and PDQ last said (OU, status, last user, last sync, hostname, MAC, model), saved at the moment of deletion because the nightly copies drop a deleted device within a day. Search finds a deleted device (by serial part, number, model, owner's name or email, or reason) in a Deleted group below the devices in inventory; its page shows the record, the Log and an Undelete button. Undelete (any technician) puts a record back in inventory at its old school as a Spare, with no user, room or number, and re-enrolls nothing; Undo of a delete does the same; it removes the row from the tab, so its Log entry says when it was deleted, why, by whom and what was last known, and deleting it again keeps all of that. Nothing removes a row but Undelete: archives copy the tab and Remove old Log rows never touches it. The last assigned user's name (from history) comes from People, then Former users, so a person who has left the user list still shows by name, "Jane Doe (former)"; Search for that name finds the deleted device (T48). _Avoid_: "the archive", "device archive" (an archive is a copy of the whole master record, below)

**Archive**: an unedited copy of the whole master record (every tab, and the Log with all its school years), saved in the `tech-inventory-archives` Drive folder. Made on a schedule an admin ticks in Management → Archive (daily, weekly, monthly), once a year on Aug 1 (named for the school year that ended, e.g. `Inventory 2025-26`, never deleted by the tool), and before and/or after each **bulk action** (both on by default). The Log is not archived on its own: it stays in the master record for good. _Avoid_: using the word for deleted devices, or for the Log

**PDQ hostname**: a Windows device's name, at most 15 characters, in a convention that differs by school: `<SCHOOL><MODEL>-<SURNAME>` at NES and NPS (`NPS7440-WOLFF`, synthetic), `<SCHOOL><MODEL>-<I><SURNAME>` at NHS (`NHS7440-TWOLFF`), `CO-<SURNAME><MODEL>` at Central Office. The surname, often cut short, helps confirm the assigned person's last name; it never decides it on its own (jbromberg, 2026-12-09).

## Changes and checks

**Swap**: correcting an assignment mistake. The master record's assigned persons for a set of devices are wrong, so they change to match each device's apparent user. Nothing is physically handed back. **Simple swap**: two people, each the apparent user of the other's device. **Triangle swap**: three people, each using the next one's device. There is no multi swap: when four or more are tangled, each person gets a **wrong device** finding of their own ("Heikki Kovalainen has Jacky Ickx's Chromebook"), and accepting it assigns just that device to them. The page shows each change as the serial, an ASSIGN TO → chip, and the person. *Decided 2026-12-10 in T09; "clean swap" is retired.*

**Reassignment** *(carried over)*: a tech deliberately gives a person a different device. It is a decision, not a correction, so it isn't a swap. **Repair swap**: a reassignment because the person's own device is broken. **Replace and keep / Replace and e-waste**: what happens to the old device.

**Number move** *(carried over)*: giving a loaner/station number to another device, when a loaner or lab station is replaced.

**E-waste** *(changed 2026-12-09)*: a reason for deleting a device. There is no separate e-waste list or state.

**Drift** *(carried over)*: any disagreement, for one device or person, between the master record, GAdmin, the apparent user and the loaner/station number.

**Audit**: the run that finds drift and lists it on the Audit tab with suggested fixes. **Finding**: one item it lists. **Suggested fix**: a proposed change, applied only when a tech accepts it, with a key press or a button. **Spare in PDQ** is a finding for a spare that is not a Chromebook (not in Google Admin) and is still listed in PDQ: a spare is not managed in PDQ. The choices are to change its role, or to remove it from PDQ by hand in PDQ Connect (the tool only reads PDQ, so the finding clears after the next nightly PDQ copy no longer lists it). **Incomplete device** is a finding for a device already in the record that lacks a school, a role or a required room (an import from before the rule, or an edit made elsewhere); its fix asks for what is missing (T46).

**Audit mark**: the small square on a Search result row for one open finding about that device. It reuses the Audit tab's own badge, so the glyph comes from the check (in the checks' table) and the colour from its level: orange Fix (the primary button's orange), yellow Check, grey Info. The badge's styles are defined once and shared by the Audit tab, Search rows and Management's Audit flags table. Hovering says "<check>: <the finding's text> (click to see it in the Audit)", and a click opens the Audit tab searched for that device's serial. A device gets one mark per check, worst level first, for every device the finding names (a swap marks all its devices). Nothing marks a row for a check an admin turned off (it makes no findings), a finding hidden for good, for 30 days or for one person, or a check that is one list for a whole school or model (annotate, past auto update, a model with no date), which would mark most rows. The page loads the Audit's list once in the background after the results show, so rows show no marks until it arrives, and it reloads after a change. `Audit.marks` works out which findings belong to which device; it is pure and the server sends its answer with `auditList`.

**Outside change** *(carried over)*: a change made directly in GAdmin to a field the tool writes (OU, Asset ID, annotated user, annotated location, notes), or a Windows device renamed in PDQ, not through the tool. The tool flags it and never reverts it on its own.

**Transaction**:
One action a tech took on the web page: a reassignment, a swap fix, a set of OU moves, a number move, an undo. Its changes are undone together. jbromberg's word; the IIQ Sync design called it a batch.
_Avoid_: batch, job. (A transaction over many selected devices is a **bulk action**, below.)

**Bulk action**:
One transaction that changes many devices at once: a Management → Bulk actions run (Unassign, Change school, Change role, Change room, Delete, Write the record to Google Admin), a Rollover, or an Import. It is previewed first, logged as one transaction with one Undo, and by default copied around: an archive of the whole master record before it and after it (a no-op, a failed run and Write-to-Google-Admin make none). Admins only. _Avoid_: batch action (a warranty **batch** is the laptops bought together)

**Selection**:
The list of devices an admin builds in Management → Bulk actions before choosing a bulk action. It starts empty; an admin adds a whole group with one button (each grade K to 12 and Transition Academy, each school, and each device role within its own school) or pastes serials, and removes single devices or a whole group. A grade button selects only the devices assigned to students in that grade, never spares, loaners or staff devices. The list can be exported. It is not saved: it lives on the page until the bulk action runs. _Avoid_: batch, group, cohort

**Import**: an admin's bulk action in Management → Import that reads a file. Four types, each with a sample file (a download on the page, and a copy in the `tech-inventory-imports` Drive folder): **devices**, **device assignments**, **students** and **staff**. A students or staff file is a **roster compare**: it is checked against People and changes nothing. Every import shows a **review** of all its rows and conflicts first, and runs only when each problem row is fixed or explicitly skipped. Afterwards the file moves to `tech-inventory-imports/imported/`, renamed with the date, type and technician. ADR-0005 rules 26-32 (T53-T55). _Avoid_: archive (for the imported folder), upload

**Import action**: the optional first column of a device-assignment file: `assign` (default), `replace`, `add`, `unassign` or `skip` (ADR-0005 rule 30).

**Technician settings**: what the page remembers for each technician: school, device group, column order, sort, filters and last search, kept in the `Tech_Prefs` tab so they follow the technician to any browser. Picking a school clears every column filter (ADR-0005 rules 33-35; T50, T51). _Avoid_: preferences (in anything people see), user settings (a user is a student or staff member)

**Log**:
The single record of every change, one entry per field change, grouped into transactions. Each entry names the tech who made it and the person it was about, and one search box finds either. Entries are never rewritten. The only way one goes is an admin's "Remove old Log rows" in Management → Archive (rows older than N years, default 10, after a whole-record copy, never automatic, no Undo).
_Avoid_: History (the IIQ Sync name), audit log (Google's)

**Undo** *(carried over)*: reverses a whole transaction, or one device's part of it. It skips any field changed since, and is a transaction of its own.

**Enrollment status** and **Departure record** *(carried over; the source of "left" is open, since IIQ no longer supplies it)*.

**Rollover** *(carried over, now for every school at once)*: the summer change, between June 25 and July 20. Grades advance; each school's outgoing class leaves and its incoming class arrives.

## Identity and sharing

**Person token** *(carried over)*: the stand-in for a person in logs, errors and redacted exports: `S33-K7QF4` (a student in the class of 2033) or `T-4HWN2` (staff). A keyed hash of the email.

**Identity-free** *(carried over)*: containing no email, name, username or student or staff number, only devices and person tokens. Every log line written for debugging and every error message is identity-free.

**Redacted export** *(carried over)*: a copy of a view or error that is safe to share with an AI. Only allow-listed columns go out, and people become person tokens.

**Fixture**:
Synthetic test data. Students are F1 drivers (`fixtures/f1-students.csv`, student numbers `999xxx`), staff are F1 team principals and race engineers with 4-digit staff IDs (`9xxx`), and serials start with `FX`. Each fixture record carries the **case** it exercises (`fixtures/CASES.md`).
_Avoid_: test data (on its own), sample data, mock data
