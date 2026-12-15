# Setting up a copy of ’Gansett Tech Inventory

Two copies run the same code and differ only in their settings (Script Properties):

- **The test copy** holds F1 data only and talks to the fakes. Claude pushes code to it and runs it with `clasp`.
- **The real copy** holds district data and talks to the real GAdmin, PDQ, Meraki and IIQ. Only jbromberg sets it up, signed in as the tool account. Claude never opens it, pushes to it or runs it. Optionally, Claude can read its log, which names nobody (see "Let Claude read the real copy's log" below).

**Claude's own Google account.** On WSL, `clasp` is only ever signed in as a test account made for Claude: not jbromberg's own account (it can edit other live scripts) and not the tool account. Claude's account owns the test copy and is never given the real copy's Sheet or script. Google then refuses anything Claude tries on the real copy, whatever command it runs.

## Where everything sits in Drive

One folder, owned by the tool account and shared with no one, holds everything the tool keeps:

```
tech-inventory-data/
  ’Gansett Tech Inventory         the master record Sheet; its District tab holds the district's values
  tech-inventory-archives/        copies of the whole master record (Management → Archive: weekly by default, year-end on Aug 1 if ticked, before and after each batch action)
  tech-inventory-imports/         files an admin picks on Management → Import
  tech-inventory-exports/         files saved with Export → Save in Drive
  test-data/                      the test copy: the same layout again, made-up data only
    Gansett Tech Inventory (test copy)   its own master record (same 16 tabs)
    Gansett test copy: fake GAdmin, PDQ, Meraki and IIQ data   the one extra: the fake outside systems
    tech-inventory-archives/
    tech-inventory-imports/
    tech-inventory-exports/
```

You make `tech-inventory-data` and `test-data`. Setup makes the archive, imports and exports folders next to each master record (`setupSheet` for the real copy, `setupTestCopy` for the test copy), so both copies have the same layout from the start.

**Share `test-data` with Claude's test account (Editor), never `tech-inventory-data`.** Sharing a folder shares everything inside it, including the real master record and its District tab. District values are not people, but they are district data agents stay away from.

## The test copy (T23)

Claude does steps 2 to 4; jbromberg does steps 1 and 5.

1. **jbromberg:** sign `clasp` in on WSL as Claude's test account. In the Claude Code prompt, type `! clasp login --no-localhost`, open the link it prints in a browser profile signed in as that account (not your own), and paste the code back. `! clasp show-authorized-user` should name the test account.
2. **Claude:** build the test copy: `node app/test-copy/build.js`. This puts the app's files, `TestCopy.js` and `FixtureData.html` (the F1 fixtures) in `app/build/test-copy/`.
3. **Claude:** make the project once, from `app/build/test-copy/`: `clasp create --type sheets --title "Gansett Tech Inventory (test copy)"`. This makes a Google Sheet in Claude's test account's Drive with the script attached. Then `clasp push -f` sends the code. **jbromberg:** in Drive, move that Sheet into `test-data` (the test account sees the shared folder under Shared with me).
4. **Claude:** publish it: `clasp create-deployment --description "test copy"`. Publishing gives the page a fixed web address (it ends in `/exec`) that stays the same when new code is pushed and redeployed.
5. **jbromberg, once:** open the Sheet → **Extensions → Apps Script**, pick `setupTestCopy` in the function list, click **Run**, then **Review permissions → Allow** (Google asks once). It makes a second Sheet for the fake systems' data in the same folder as the first (`test-data`), loads the F1 technicians and devices, makes you an admin, and starts the nightly copies, which take a few minutes.

Then open the `/exec` address. You are an admin with every school.

To refresh the code later, Claude runs: `node app/test-copy/build.js && cd app/build/test-copy && clasp push -f && clasp redeploy <deployment id> --description "<what changed>"`.

## The real copy

Before this, the district gives the tool account and its GAdmin role ([T21](../wayfinder/gti-v1/tickets/T21-ask-district-tool-account.md)). The real GAdmin, PDQ, Meraki, IIQ and Dell calls are written (`RealServices.js`) but have never run against a real system: step 6 (the role test, [T22](../wayfinder/gti-v1/tickets/T22-role-test-on-a-spare.md)) and step 8 (Test connections) are their first real calls. The day-one import waits on [T19](../wayfinder/gti-v1/tickets/T19-day-one-and-iiq-cutover.md).

1. **Check who `clasp` is on WSL.** `! clasp show-authorized-user` must name Claude's test account. If it names you or the tool account, run `! clasp logout`. Claude's account is never added to this Sheet or script.
2. **Sign in to Google as the tool account** (in a separate browser profile, so your own account stays out of it). Everything below must be done as the tool account: timed jobs run as whoever creates them, and whoever owns the script can make it do anything the tool account's role allows (T01, T06).
3. **Make the folder, the Sheet and the script.** In the tool account's Drive make a folder named `tech-inventory-data` and share it with no one. Open it, then **New → Google Sheets**, name the Sheet `’Gansett Tech Inventory`, then **Extensions → Apps Script**. Put the files from `app/apps-script/` in it (paste each one, or `clasp push` from a computer where the tool account is signed in to `clasp`, then `clasp logout` there). Never add `TestCopy.js` or `FixtureData.html`.
4. **Settings.** In the script editor: **Project Settings (gear) → Script Properties → Add script property**:
   - `SHEET_ID`: the Sheet's ID, the long part of its address between `/d/` and `/edit`.
   - `SERVICES`: `real`.
   - `FIRST_ADMIN`: your own email, so you can open Management.
   - `PDQ_KEY`: a PDQ Connect API key with read scopes only (PDQ Connect → Settings → API keys).
   - `MERAKI_KEY` and `MERAKI_ORG_ID`: a key made while signed in as a read-only, org-level Meraki admin, and the organization's ID (research/meraki-lookup.md).
   - `IIQ_SITE` (the part before `.incidentiq.com`), `IIQ_SITE_ID` and `IIQ_TOKEN`: from IIQ's Developer Tools page; a token that can only read users is enough.
   - `DELL_CLIENT_ID` and `DELL_CLIENT_SECRET`: the TechDirect warranty API key, when the district has one (T36). Without it, Check at Dell says Dell is not set up; nothing else changes.
   - Google Admin needs no key: the tool account's own role is used (T01).
5. **Run once, in the editor:** `setupSheet` (makes and locks the tabs and adds you as the first admin; Google asks for permission once: **Review permissions → Allow**), then `installTriggers` (the 2 a.m. nightly copies and the Sunday 3 a.m. Dell warranty check).
6. **The role test on one spare Chromebook (T22).** Add these Script Properties, then pick `roleTest` in the editor's function list and click **Run**. The result is in the **Execution log**: one line per Google Admin call, PASS, FAIL, NOTE or SKIP. It names no person, serial, email or MAC, so paste it into T22 or to Claude as it is. The test puts the device's four fields and its OU back the way they were.
   - `ROLE_TEST_SERIAL` (needed): a spare Chromebook nobody is using.
   - `ROLE_TEST_OU`: a second OU the role covers; the spare moves there and back.
   - `ROLE_TEST_USER`: one student or staff address, to read.
   - `ROLE_TEST_OUTSIDE_SERIAL` and `ROLE_TEST_OUTSIDE_USER`: a device and a user in OUs the role does **not** cover. Reading them may be allowed; a write to the device must be refused (the test writes back the value it already has, so nothing changes even if it is let through).
   - `ROLE_TEST_DEPROVISION`: only a device **already bound for e-waste**. Deprovisioning cannot be undone; leave it empty to skip.
   - `ROLE_TEST_OU_PARENT`: only if the district granted OU Create; the test makes an OU called "Role test (delete me)" under it, which you then delete in Google Admin.
   - Delete the `ROLE_TEST_*` properties afterwards.
7. **Publish:** **Deploy → New deployment → Select type: Web app**. *Execute as:* **Me** (the tool account). *Who has access:* **Anyone within nssk12.org** (the page itself lets in only the technicians on its list). **Deploy**, then copy the address ending in `/exec`. To check: T23 asks whether "Me" means the owner or whoever deploys; both are the tool account if you follow step 2.
8. **Check the connections:** open the `/exec` address → **Management → Status → Test connections**. Each system should say OK; a failure names the system and Google's or the vendor's answer (no records are shown).
9. **District settings:** open the `/exec` address → **Management → District**. Check the email domain and how many digits student numbers and staff IDs have, then **Save…**. This fills the master record's **District** tab; until then Status says the sample values are in use.
   Also in Management: **Archive** already names its folder `tech-inventory-archives` and starts with weekly copies and a copy before and after each batch action ticked; tick daily, monthly or the Aug 1 year-end copy if you want them. **Import** and **Exports** make `tech-inventory-imports` and `tech-inventory-exports` next to the Sheet the first time they are opened or used.
10. **Add the technicians:** open the `/exec` address → **Management → Technicians → Add a technician…**. Ask one of them to open **Management → Status**: "Runs as" must name the tool account, not them (T22).
11. **Google Admin writes:** Management → Status shows them **On**. Turn them **off** for the first days if you want the record and Log to fill before anything reaches GAdmin; turning them on again writes what waited.

## Let Claude read the real copy's log (optional)

This lets Claude debug the real copy from its log, while Google still refuses Claude everything else. It is safe because of what the code logs. Every log line goes through `Debug.write`, which scrubs emails and 4-digit-plus numbers. People appear only as HMAC tokens (`S29-K4M2P`, `T-…`). An error from outside becomes a reference, plus the shape of any value it quoted (`<text 11 chars: 10 letters, 0 digits, 1 spaces>`), not the value. `node app/test/run.js` proves it on the F1 data: it fails if any log line or error names a person.

As the tool account:

1. **A Cloud project for the log.** At https://console.cloud.google.com/projectcreate make a project, e.g. `gansett-inventory-logs`. If the district stops staff making Cloud projects, ask for one. Note its **project number** and **project ID**.
2. **Point the script at it.** Script editor → **Project Settings → Google Cloud Platform (GCP) Project → Change project** → the project number. Google may first ask you to fill in the project's OAuth consent screen: choose **Internal**.
3. **Give Claude's account the log, and nothing else.** In the Cloud project: **IAM & Admin → IAM → Grant access** → Claude's test account → role **Logs Viewer**. No other role, and no access to the Sheet or script.

On WSL:

4. Make `real-data/prod-logs/.clasp.json` (git never sees `real-data/`): `{"scriptId": "<the real script's ID>", "projectId": "<the Cloud project ID>"}`.
5. Claude runs `node scripts/prod-logs.js` (the last 200 lines; `node scripts/prod-logs.js 500 Audit` for 500 lines containing "Audit").
   - It first checks that Claude's account **cannot** open the real copy's script, and stops if it can.
   - It prints only severity, time, function and message, scrubbed a second time. A warning means the app logged something it should not have; fix the app, not the filter.
   - Claude never runs `clasp` against `real-data/prod-logs/.clasp.json` directly; the shared agent settings refuse that command.

## Settings, all of them

See [README.md](README.md#settings-script-properties).
