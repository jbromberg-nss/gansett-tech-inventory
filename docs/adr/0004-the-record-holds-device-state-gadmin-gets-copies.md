---
status: accepted
date: 2026-12-09
---

# The master record holds each device's school and role; GAdmin gets copies

The master record holds every device's school, device role, loaner/station number, assigned person and notes, for every kind of device. The tool writes five GAdmin fields from them: the OU, the Asset ID, the annotated user, the annotated location and the notes. A hand change to any of the five in GAdmin is an outside change, flagged for a tech to settle, not a new fact the record takes on its own. jbromberg chose this on 2026-12-09 in [T08](../../wayfinder/gti-v1/tickets/T08-master-record-contents.md).

This reverses the IIQ Sync design's ADR-0003 (`U:\Projects\IIQ Sync Project\docs\adr\0003-device-state-from-ou-and-loaner-station-number.md`), where the GAdmin OU was a Chromebook's real state.

**Why:** "every device at every school" brings in Windows laptops, displays and desktops, which have no OU. Holding school and role in the record gives every device the same shape, and the GAdmin OU becomes one more copy, like the annotated user.

## Considered options

- **The GAdmin OU decides, as in the IIQ Sync design.** Hand OU moves take effect at once, but Chromebooks and everything else would follow different rules, and the record would have two sources of a device's state. Rejected.

## Consequences

- An OU moved by hand in GAdmin shows up as an Audit finding until a tech accepts it into the record or puts it back.
- Day one has to seed every device's school and role from today's OUs, Asset IDs and PDQ hostnames (T19).
- The tool owns GAdmin notes, which were unused before; a tech adds notes through the web page.
