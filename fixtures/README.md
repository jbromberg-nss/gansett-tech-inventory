# Fixtures

Synthetic test data only. No real student or staff member appears here, and no real data may ever be added (`.gitignore` blocks every CSV and spreadsheet outside this folder). Students are F1 drivers; staff are F1 team principals, CEOs and race engineers. Every serial starts with `FX`, which the real GAdmin and PDQ layers refuse.

**Which record exercises which case:** [`CASES.md`](CASES.md) (generated).

## Hand-kept lists (edit these)

- **`f1-students.csv`**: 485 F1 drivers as students, columns `Grade_Level` (0 = K, up to 12), `Student_Number`, `Last_Name`, `First_Name`, `Placement` (`OOD` for out-of-district, else blank) and `Added` (set on the 90 rows added 2026-12-11; they get the newer Chromebook models).
  - 2026-12-11: 90 more obscure drivers (80 across NES, NPS and NHS, 10 placed OOD). OOD Chromebooks sit in an assumed `OOD/Students/<class year>` OU, invented until the real OU is known.
  - Grades 5–8 (250 drivers) come from a sample roster of the owner's Library Loaner Ledger (the sibling project), accents in plain ASCII. Student numbers are that tool's made-up ones, so a driver has the same number in both tools.
  - Grades K–4 (NES, 42) and 9–12 (NHS, 103) were added on 2026-12-09. Three of the grade-12 rows (`van de Poele`, `Noda`, `Papis`) are Transition Academy students.
  - Student numbers sit in the `999xxx` block, so they can't be mistaken for real ones. *(Until 2026-12-09 this copy carried look-real numbers inherited from the IIQ Sync Project.)* Treat them as identity in logs anyway.
- **`drive-tables.json`**: the cells of a Google Sheet and an Excel file in the imports folder (rule 77), keyed by file name (`F1 new devices (Google Sheet)`, `f1-new-devices.xlsx`), so the fake Drive can read them without a binary xlsx in the repo. Synthetic serials only.
- **`f1-staff.csv`**: 66 staff (24 original, 40 added 2026-12-11 from non-driver F1 figures), columns `Staff_ID` (4 digits, `9xxx` block), `Last_Name`, `First_Name`, `Home_School` (`CO`, `NES`, `NPS`, `NHS`), `Username` (the AD and email name), `Tech_Role` (`admin`, `tech` or blank). Techs: Stefano Domenicali (admin, CO), Laurent Mekies (NES), Andrea Stella (NPS), Fred Vasseur (NHS).

## District values

`district.sample.json` holds the invented district values the generator writes into the fixtures: AD domain and path (`district.local`, `DISTRICT\<user>`), Wi-Fi names, email domain, and the digits of student numbers and staff IDs. Its `schools` list is the F1 copy's Management → Schools; each school's `iiqLocation` is the location name `iiq-users.json` gives its people. A file with the same keys can rename OUs (`ouRename`, sample path → name) and add OUs no case uses (`extraOUs`).

The district's own values live in `real-data/district.json` (gitignored). Build a real-flavoured set from it with

```
node fixtures/generate.js --district real-data/district.json --out real-data/fixtures
```

The preview and the test copy use `real-data/fixtures` when it exists; the tests always use the sample set here.

## Generated files (don't edit; run `node fixtures/generate.js`)

The generator is deterministic and has no dependencies: the same lists give byte-identical files. Its "today" is **2026-12-09**; usage runs from 2026-10-26 to 2026-12-08 (school days skip weekends, Nov 11 and Nov 26–27). Each file holds records in the real API's shape, one per line. Paging, envelopes, errors and state changes are the fakes' job.

| File | What it is | Shape |
|---|---|---|
| `gadmin-orgunits.json` | A made-up OU tree in the pattern the tool writes (`<school>/Students/<class year>`, `<school>/Faculty`, `Central Office`, `OOD`, `Transition`) with plain invented device OUs. The real tree stays out of git, in `real-data/` | Directory API `orgunits` |
| `gadmin-users.json` | Every student and staff member | Directory API `users`; the student or staff number is in `externalIds` |
| `gadmin-chromeos-devices.json` | Chromebooks, Chromeboxes and Flex laptops | Directory API `chromeosdevices`, including `recentUsers`, `activeTimeRanges` (last 30 days) and `lastKnownNetwork` |
| `usage-truth.json` | Serial → `[date, email or null, minutes]` per sign-in session: the truth behind GAdmin recent users and active time. `null` is a stray day (switched on, nobody signed in); `@unmanaged` is a personal account | Not an API: the fake derives recent users, active time and (optional) Reports sign-in events from it, and can play days forward |
| `pdq-devices.json` | Windows devices | PDQ legacy v1 REST (`camelCase`) |
| `meraki-clients.json` | Lowercase colon MAC → `clients/search` response. A MAC that isn't listed is a 404 | Meraki `getOrganizationClientsSearch` |
| `iiq-users.json` | Every student and staff member as IIQ holds them: student number or staff ID, grade, school | Incident IQ v1 user records (`UserId`, `FirstName`, `LastName`, `Email`, `SchoolIdNumber`, `Grade`, `LocationName`, `RoleName`, …); location and role names, `Username` and the `Grade` text are assumed |
| `assignments.csv` | Who the master record should say has each device on day one, with its school (never blank: the generator stops if a device has none), device role, loaner/station number, the PDQ hostname at that time, and the case tags | Domain terms, not the master record's columns (those are the master record's own) |
| `CASES.md` | Every case, what it exercises, and its records | Markdown |

## Conventions and invented details

- **Emails** are `<first initial><last name, letters only><YY>@nssk12.org` for students (YY = class year; class year = 2039 − grade in 2026-27) and `<username>@nssk12.org` for staff. When two students derive the same email, the second gets the first two letters of the first name (`mischumacher34`). The tool never builds an email from a name; it reads them from GAdmin.
- **MACs** start `02:F1` (Wi-Fi) or `02:F2` (Ethernet): GAdmin writes them as 12 lowercase hex digits, PDQ as uppercase with colons, Meraki as lowercase with colons.
- **IPs**: school subnets are `10.10` NES, `10.20` NPS, `10.30` NHS, `10.40` CO. The district's public IP is `198.51.100.10`; a home is `203.0.113.57` (documentation ranges).
- **GAdmin annotated user** shows the world before the tool: mostly the enrolling tech's email (counts as unset), about half of NPS in the Feb 2026 prototype's `First Lastname (grade)` form with last year's grade, some NHS blank.
- **Invented** where the real fact is unknown (check before the real copy): Chromebook models and AUE dates, the NHS loaner numbering (`NHS-L01`…), the Meraki network, SSID, AP and switch names, the AD sub-OUs for PDQ devices, and whether real GAdmin users carry the student or staff number in `externalIds`.
- **Scale:** the fixtures are sized to exercise every case, not a whole district's fleet. Scale tests multiply them.
