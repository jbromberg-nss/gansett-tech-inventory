# ’Gansett Tech Inventory: the app

The Apps Script web app over the master record. Built and tested only against fakes ([ADR-0003](../docs/adr/0003-built-and-tested-against-fakes.md)) and F1 fixtures ([`fixtures/`](../fixtures/README.md)).

## Run the tests

```
node app/test/run.js
```

No npm packages. Add a word to run only matching files: `node app/test/run.js gate`. The run ends with a check that nothing the code logged or threw names a person.

## Run the preview

```
node app/preview/server.js
```

Open http://localhost:8787/ (or http://localhost:8787/?q=FXVM0SD to open one record). It serves the real `Index.html` through the real `doGet`, signed in as Andrea Stella (an NPS tech), with the nightly copies already run so models, last active and the Meraki lookup show. `--as sdomenicali@nssk12.org` signs in as an admin; `--port` changes the port. Data resets on restart.

Screenshot from WSL (Windows Chrome reaches WSL's localhost):

```
"/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --disable-gpu --no-first-run --user-data-dir='C:\Users\jbromberg\AppData\Local\Temp\gti-sk' --window-size=1280,900 --virtual-time-budget=4000 --screenshot='U:\Projects\Gansett-Tech-Inventory\app\preview\shot.png' 'http://localhost:8787/?q=FXVM0SD'
```

Click through the page in a browser (unassign with its 10-second undo, cancel, undo from the Log, reassign picker, role change to a numbered role, room edit, Log search (on the server, keeping the caret), hash lookup, Audit: accept a fix, hide and unhide; Management Status, Technicians and Audit flags). Start the preview as an admin first: `--as sdomenicali@nssk12.org`. The results print as PASS/FAIL lines:

```
"/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --disable-gpu --window-size=1400,1000 --virtual-time-budget=360000 --dump-dom 'http://localhost:8787/?selftest=1' | grep -A70 'pre id="selftest">SELFTEST'
```

`?selftest=1` makes the preview server add `preview/selftest.js`; the Apps Script page never has it. Start the server as an admin for the Management steps (`node app/preview/server.js --sample --as sdomenicali@nssk12.org`). Restart the preview before a second run (it changes the data). The first self-test page load also adds four Log entries from 2012, for the Management → Archive → Remove old Log rows step (T45).

The self-test includes Management → Bulk actions' selection step (T44): grade, school and role buttons, ✕, Add serials, a small run, and NPS (over 300 devices) in 2 runs, once with run 2 made to fail and once in full. `?selftest=shot-bulk` runs no checks: it builds a selection and a preview on that tab and stops, for a screenshot (`app/preview/shot-bulk.png`; same Chrome command as above, `--window-size=1400,1500 --virtual-time-budget=20000`). The other `shot-` names (`search`, `searchflags`, `audit`, `log`, `import`, `status`, `flags`, `exports`, `archive`, and `device` with `&q=<serial>`) do the same for their page; they are how the screenshots in `docs/screenshots/` were made (see below). Start the preview with `--sample` to be sure it serves only the committed F1 fixtures.

The self-test also covers Search's Audit marks, in three steps: the squares appear on the rows after the Audit has loaded (all three colours, none from a school-wide list), the hover text and the glyph, a click opens the Audit searched for that device, and turning a check off in Management leaves no mark until it is turned back on. Which findings mark which device is `Audit.marks`, tested in `test/auditmarks.test.js`.


### Screenshots for the README

The pictures in [`docs/screenshots/`](../docs/screenshots/) come from this preview and nothing else. Their email addresses end in `example.org`, so first build a fixture set with that domain (it goes in the gitignored `.scratch/`):

```
mkdir -p .scratch
node -e "const d=require('./fixtures/district.sample.json'); d.emailDomain='example.org'; require('fs').writeFileSync('.scratch/district-example.json', JSON.stringify(d,null,2))"
node fixtures/generate.js --district .scratch/district-example.json --out .scratch/fixtures-example
node app/preview/server.js --port 8820 --fixtures .scratch/fixtures-example --district .scratch/district-example.json --as sdomenicali@example.org --showcase
```

`--showcase` adds a few made-up edits, an assignment, three deleted devices and one kiosk changed by hand in Google Admin, so the Log, a device's history, the Deleted group and a device page's "Needed" and "differs" marks have something to show, and a class cart of laptops (one per kind of Audit finding, set to Room 204) gives Search several different Audit marks (leave it off for the self-test, which expects a quiet Log). A port of its own (8820 here) means the pictures do not catch a preview another task left running.

Take each picture with Windows headless Chrome and `?selftest=shot-<name>` (the full list is the `SHOTS` object in `preview/selftest.js`), with `--force-device-scale-factor=1`, `--hide-scrollbars`, `--virtual-time-budget=20000` and `--screenshot=<file>`; set the window height to crop the empty space at the bottom, and look at every picture before keeping it (nothing cut off, blank, still loading or showing a "Filtered out…" loading line). Two widths:

- **1200 px** for Search, the device page and the Audit (the header fits on one line; below 1100 px the device page drops from three columns to two, and below about 1150 px the header tabs wrap). `search-with-filtered-out.png` is `shot-filtered` ("pro 14": two rows, then the greyed Filtered out and Deleted groups) at `--window-size=1200,791`; `search-with-audit-flags.png` is `shot-searchflags` ("room 204": the class cart) at 1200,787. The device pages are `shot-device&q=<serial>`: `FXVM0SD` (history) at 1200,937, `FX2NH8K` (former user) at 1200,997, kiosk `FX78UXDFU1J3` (Needed and differs) at 1200,901. `audit-findings-and-fixes.png` is `shot-audit` at 1200,735, cut after the fifth finding (`&aq=<text>` types into the Audit box).
- **860 px** for the Log and Management pages (at 860 px the narrow header puts the tabs on their own row instead of wrapping them): `shot-log` 860,848; `shot-bulk` 860,1765 (cut after the first preview row); `shot-import` 860,1154; `shot-status` 860,1336; `shot-archive` 860,600.

Other states: `shot-omnibox&q=<serial>` (a device page with the look-up box's suggestions open), `shot-mgmt&sub=<status|techs|...>` (any Management page as it opens), `shot-about`, `shot-flags`, `shot-exports`, `shot-search`. The Network card (access-point names and addresses) and the Services card (the tool account) are removed from the page for the picture, and the Audit detail line is cut shorter, as the page already cuts long ones.

Last, run `python3 scripts/frame-screenshots.py`: it draws a gold border into every PNG in `docs/screenshots/` (GitHub drops a README's inline styles, so the border has to be in the picture) and skips the ones it already framed.

## Folders

- `apps-script/`: what goes to Google (`.claspignore` allow-lists it). One shared global scope, so modules are objects (`Core`, `Store`, `Gate`, `Services`, `Jobs`); top-level functions without a trailing `_` are the page's API, and each one passes the gate.
  - `Core.js`: pure logic, no Apps Script services.
  - `Schema.js`, `Store.js`: tabs (each cut to its own columns, so the Log costs 11 cells a row, not 26), locks, one atomic write per action. The Log grows for good, so nothing reads it whole: `Store.readLogTail`, `readLogColumns`, `findLogRows` and `readLogRows` read the newest rows, one or two columns, or just the rows found (one Sheets `values.batchGet` for scattered rows).
  - `Gate.js`: tech, admin, owner and trigger gates; `serve_` wraps every page call.
  - `Services.js`, `RealServices.js`, `FakeGAdmin.js`, `FakeReadOnly.js`: GAdmin, PDQ, Meraki and IIQ users, real or fake by the `SERVICES` setting. `Services.js` lists every interface method.
  - `FakeStore.js`: where the fakes keep records and changes (memory under node; the fake-data Sheet in the test copy). `FakeControl.js`: steer the fakes: failure rules, the fakes' today, playing days forward.
  - `Jobs.js`: chunked timed jobs that save their place.
  - `Plan.js`: pure rules for changes: roles and numbers, what GAdmin should hold, the notes history, undo plans, the wide Log export, AI-safe hashing and scrubbing.
  - `Actions.js`: every Search change as one transaction (one Sheet write under the lock), then GAdmin per device outside the lock, each result in the Log before the next; undo; the Google Admin writes switch and catch-up.
  - `Copies.js`: the nightly copies of GAdmin devices, PDQ devices and the user list (GAdmin users joined with IIQ), as chunked jobs. After a whole People read, a person it no longer lists moves to the `Former_People` tab (skipped when the read failed, was empty, or lacks over 25% of everyone; `Copies.markFormer`). Names everywhere come from `Views.finder`/`Views.namer`: People, then Former_People.
  - `Views.js`: what the page reads: search list, device and user pages, the Meraki lookup, the Log, exports, hash lookup, the AI-safe problem report, Management Status.
  - `Admin.js`: the technicians list.
  - `Import.js`, `Bulk.js`, `Rollover.js`: Management's Import (T28), Bulk actions and Rollover (T29); each previews, then writes one transaction.
  - `RealServices.js`: the real Google Admin, PDQ, Meraki and IIQ layers (SERVICES=real only).
  - `Audit.js`: Audit's 56 checks (every register check marked Include in v1, plus swaps and triangle swaps from the `Usage` tab, which the nightly GAdmin copy fills one active day at a time), worked out live from the record, the user list and the nightly copies; each fix is an ordinary action (or `resyncDevice`/`resyncDevices`, which write the record's values to GAdmin); hide and unhide; the checks' on/off, level and N.
  - `Models.js`: Management → Models, each model's auto update end (from GAdmin, or typed for ChromeOS Flex).
  - `Archive.js`: Management → Archive, copies of the whole master record (Drive): scheduled, year-end on Aug 1, and before/after each bulk action. The Log is never moved out of the master record.
  - `LogSize.js`: how full the master record is (Management → Status shows the Log's rows and the share of Google's 20 million cells, amber from 50%, red from 80%) and Management → Archive's "Remove old Log rows" (years, default 10): preview, a whole-record copy first (no copy, no run), then the old rows go in one write with one Log entry, together with any Former_People row no remaining Log row, device or deleted device names. Admin only, never automatic, no Undo; the copies still hold the rows.
  - `District.js`: Management → District, the values that differ by district (email domain, digits of student numbers and staff IDs), kept in the master record's **District** tab; sample values while it is empty.
  - `Warranty.js`, `FakeDell.js`: Dell warranty end dates (T36), weekly and from Check at Dell.
  - `RoleTest.js`: `roleTest`, the one-time role test on a spare Chromebook (T22), run in the real copy's editor by the tool account.
  - `Code.js`: `doGet` and the page functions. `Index.html`: the page.
- `local/`: node-only support shared by tests and preview: fakes of the Apps Script services, the fixture loader, the app loader, the identity scanner.
- `test/`: `*.test.js` files and `run.js`.
- `preview/`: the preview server and its in-browser self-test.

## Settings (Script Properties)

District values are not here: they live in the master record's **District** tab (Setting, Value, Meaning), set from Management → District. While the tab is empty the tool uses sample values, and the email domain is `FIRST_ADMIN`'s.

`SHEET_ID` (the master record), `SERVICES` (`fake` unless exactly `real`), `TOKEN_KEY` (made on first use), `FIRST_ADMIN` (added by `setupSheet()` when Techs is empty).
`GADMIN_WRITES`: the Google Admin writes switch, JSON `{on, by, when, why}`; missing means on. Set it from Management → Status, not by hand.
`PDQ_KEY`, `MERAKI_KEY`, `MERAKI_ORG_ID`, `IIQ_SITE`, `IIQ_SITE_ID`, `IIQ_TOKEN`: the real systems' keys (read-only), used only when `SERVICES` is `real`; see SETUP.md. Google Admin uses the tool account's own access.
`DELL_CLIENT_ID`, `DELL_CLIENT_SECRET`: the TechDirect warranty API key (real copy only).
`ROLLOVER_STAY`: schools whose devices stay (as spares) when a student moves school at rollover, e.g. `NES`; empty means devices follow students.
`ARCHIVE` (T14, Management → Archive): JSON with `daily`, `weekly`, `monthly`, `yearly` (Aug 1), `day` (Sun to Sat), `monthDay` (1 to 28), `keep` (newest scheduled copies kept, 0 = all), `before` and `after` (copy around each bulk action), `batchKeep` (newest bulk copies kept, 0 = all) and `folder` (next to the master record Sheet; default `tech-inventory-archives`). `Import.js` also reads files from `tech-inventory-imports`, and exports can be saved in `tech-inventory-exports`, both next to the master record. `ARCHIVE_LAST` and `ARCHIVE_ERROR` are written by the tool. Archiving needs the Drive scope in `appsscript.json`.

`MODEL_AUE` (T14, Management → Models): JSON `{ "model": "YYYY-MM" }`, the month support ends for each ChromeOS model Google Admin gives no auto update date for (ChromeOS Flex). Set from Management → Models; each change is a Log line.

`ALERT_EMAILS` (T37): district addresses that get an email when a nightly copy fails, at most once a day per copy; empty means no email.
`MERAKI_SKIP_SSIDS` (T31): words that mark SSIDs whose unknown clients Audit ignores; default `guest`.
`DEVICE_GRADES` (T27): which grades get their own device, e.g. `NES:3-5 NPS:5-8 NHS:9-12` (K is 0). Empty means every grade; "Student has no assigned device" then relies on the 5 days of use alone.
`OOD_OU` (T26): where an out-of-district student's Chromebook goes in Google Admin. Empty (the default) leaves it where it is; `class-year` uses `/OOD/Students/<class year>`; an OOD path such as `/OOD` uses that one OU.
`HASH_KEY`: the key for the 8-character hashes in AI-safe files (made on first use). Changing it changes every hash, so old AI-safe files no longer match.
`FULL_EXPORTS`: `technicians` lets technicians export full files too; anything else keeps full exports admins-only. Set it on Management → Exports.

`HASH_KEY`, `HASH_KEY_CHANGED`: the AI-safe hash key, made on first use, and the date an admin last changed it on Management → Exports (Change the hash key…). Never copy the key anywhere.
`AUDIT_FLAGS`: each Audit check's on/off, level (Fix, Check, Info) and N, JSON; set from Management → Audit flags.
`COPY:gadminDevices`, `COPY:pdqDevices`, `COPY:people`: each nightly copy's last good run, state and row count (written by the copies).
Test copy only: `FAKE_DATA_SHEET_ID`, the fake-data Sheet the fakes keep their state in (one tab per collection, `key` and `json` columns; fill it with `FakeStore.seedSheet(id, fixtures)`).

## Steering the fakes

From a test (`app.ctx.FakeControl`) or the test copy's editor (`FakeControl`):

```
FakeControl.fail({ system: 'gadmin', method: 'listDevices', status: 403 })            // reason userRateLimitExceeded
FakeControl.fail({ system: 'gadmin', method: 'moveDevices', status: 'timeout', after: 20 }) // 20 of 50 moved, all "unknown"
FakeControl.fail({ system: 'meraki', method: '*', status: 429, retryAfter: 3, times: 2 })
FakeControl.fail({ system: 'pdq', method: 'listDevices', status: 'empty' })          // 200 with no records
FakeControl.playDays(7)                                // today moves on; each device repeats last week
FakeControl.addSession('FXVM0SD', '2026-12-09', 'twolff@nssk12.org', 45)
```
