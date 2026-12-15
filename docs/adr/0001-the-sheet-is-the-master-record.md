---
status: accepted
date: 2026-12-09
---

# The tool's Sheet is the master record, and the web page is the only way in

The tool's own Google Sheet is the only record of which person has which device, for every school and every device. Techs change it only through the tool's web page; its tabs are locked against hand edits. GAdmin gets a copy of each assignment, written directly by the tool. IIQ no longer records assignments; it keeps help-desk tickets. jbromberg chose this on 2026-12-09, after the district meeting on the IIQ Sync design gave him the go-ahead to design it.

**Why:** IIQ's owner was the least accurate copy of who has what, and keeping it meant waiting for IIQ's nightly sync before any fix reached GAdmin. Google's own sign-in data already says who uses a device; recording the assignment once, in a Sheet the tool controls, removes the copy that drifts and makes a fix land in seconds.

## Considered options

- **IIQ as the record, the tool writing IIQ only** (the IIQ Sync design, its ADR-0001). It needs no Google approvals, but every fix waits a night, five IIQ behaviours were unproven, and IIQ setup has to be maintained each year. Rejected.
- **GAdmin written directly, IIQ owners kept in step.** Fixes are quick, but there are two records to keep in agreement and IIQ access is still needed. Rejected.

## Consequences

- The Sheet must be protected like a system of record: locked tabs, a Log of every change, undo, and backups.
- Anyone who used to look up an owner in IIQ (help desk, repair check-in) uses the web page instead.
- Existing IIQ owners are either imported once or cleared; that is decided in the day-one ticket.
- *Added 2026-12-09 by T08:* the tool also reads IIQ user records each night, read-only (student number or staff ID, grade, school), until GAdmin fields filled from AD or a PowerSchool API replace it. IIQ still holds no assignments.
- The IIQ Sync design's ADRs on device state, class-year OUs, person tokens, outside changes, undo and people keyed on email carry over in spirit; each tab's ticket adapts them.
