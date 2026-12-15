# ’Gansett Tech Inventory

The district's record of every device and who has it. The record is one Google Sheet, and the only way to change it is an Apps Script web page that the district's techs sign in to with Google. The web page writes Google Admin (GAdmin) device records directly. It reads PDQ (read-only) for Windows devices and can also read Meraki (read-only) to locate a device and show its current internal IP.

It replaces the IIQ Sync Project design (`U:\Projects\IIQ Sync Project`), which kept assignments in Incident IQ. Most design principles carry over from that design; see the map's Notes.

## Where things are

| What | Where |
|---|---|
| Plan and decisions in progress | [`wayfinder/gti-v1/MAP.md`](wayfinder/gti-v1/MAP.md) (local wayfinder tracker; see [`wayfinder/README.md`](wayfinder/README.md)) |
| Glossary | [`CONTEXT.md`](CONTEXT.md) |
| Decisions | [`docs/adr/`](docs/adr/) |
| Test data | [`fixtures/`](fixtures/) (synthetic only) |
| How the built version is laid out in Google, and how changes reach it without real data | [`docs/changing-the-live-app-without-real-data.html`](docs/changing-the-live-app-without-real-data.html) |
| Every Google Drive file the tool keeps, real copy and test copy | [`docs/google-drive-files.html`](docs/google-drive-files.html) |

List the takeable tickets (from Windows PowerShell, or from WSL through `powershell.exe`):

```
powershell -ExecutionPolicy Bypass -File wayfinder/frontier.ps1
```

## Privacy

No real student or staff data is ever read by an AI or committed here. The tool is built and tested on synthetic data: F1 drivers as students, F1 team principals and race engineers as staff. `.gitignore` blocks every CSV and spreadsheet outside `fixtures/`.

**District values stay out of the code.** What differs from one district to the next lives in data, with a sample committed here:

| | Where the real values live | What the repo carries |
|---|---|---|
| The tool's own settings (email domain, digits of student numbers and staff IDs) | The **District settings** Google Sheet next to the master record, made from Management → District | Sample values, used when there is no such sheet (demo, tests, a fresh copy) |
| Fake GAdmin, PDQ, Meraki and IIQ data with the district's own flavour (AD domain, Wi-Fi names, OU names) | `real-data/district.json` and `real-data/fixtures/` on Jake's computer (gitignored); the preview and the test copy use them when they exist | `fixtures/district.sample.json` and the sample fixtures built from it |

A test (`app/test/district.test.js`, last one) fails if any file git would publish holds a value from `real-data/`, or a pattern listed in `real-data/never-public.txt`.

## Stretch goal

A PowerSchool add-on, after the first version works.
