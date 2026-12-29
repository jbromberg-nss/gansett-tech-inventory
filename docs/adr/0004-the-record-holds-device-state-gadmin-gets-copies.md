---
status: accepted
date: 2026-12-09
---

# The master record holds each device's school and role; GAdmin gets copies

The master record holds every device's school, device role, loaner/station number, assigned person and notes, for every kind of device. The tool writes five GAdmin fields from them: the OU, the Asset ID, the annotated user, the annotated location and the notes. A hand change to any of the five in GAdmin is an outside change, flagged for a tech to settle, not a new fact the record takes on its own. jbromberg chose this on 2026-12-09 in T08. **A change writes only the GAdmin fields it touches** (amended 2026-12-28, below).

This reverses the IIQ Sync design's ADR-0003 ("device state from the OU and the loaner/station number"; that design is not part of this repository), where the GAdmin OU was a Chromebook's real state.

**Why:** "every device at every school" brings in Windows laptops, displays and desktops, which have no OU. Holding school and role in the record gives every device the same shape, and the GAdmin OU becomes one more copy, like the annotated user.

## Considered options

- **The GAdmin OU decides, as in the IIQ Sync design.** Hand OU moves take effect at once, but Chromebooks and everything else would follow different rules, and the record would have two sources of a device's state. Rejected.

## Consequences

- An OU moved by hand in GAdmin shows up as an Audit finding until a tech accepts it into the record or puts it back.
- Day one has to seed every device's school and role from today's OUs, Asset IDs and PDQ hostnames (T19).
- The tool owns GAdmin notes, which were unused before; a tech adds notes through the web page.

## Amended 2026-12-28: a change writes only the GAdmin fields it touches ("only what changed")

jbromberg decided this on 2026-12-28 (review round 2, decision D9). Until then every change to a device rewrote all five GAdmin fields that differed from the record, so editing a device's notes also overwrote an Asset ID, user, location or OU somebody had typed by hand in Google Admin, before anyone saw it in the Audit. That contradicted "flagged for a tech to settle, never reverted on its own" above. Now:

- **One mapping, in one place** (`Plan.GOOGLE_FEEDS`, `Plan.googleFieldsFor`): the person feeds the annotated user, the annotated location and the OU; the role feeds the same three (a spare's "Spare from Class of 20XX" text goes with its role); the school feeds the annotated location and the OU; the number feeds the Asset ID; the record's notes feed the notes; a student's grade (the summer step Advance grades) feeds the annotated user and location. A GAdmin field built from several record fields is written when any of them changed. Room, model, warranty end, MAC, name and "deliberately a spare" feed no GAdmin field of their own.
- **The GAdmin notes carry the history**, one line for every change of the device, so every change writes its history line. The device notes text in front of the history is written only when the record's notes changed; any other change leaves the text Google Admin holds as it is.
- **Whole device by nature**: Add and Undelete (and Resync, which is a technician asking for the record to be written) write all five fields. Delete blanks the user, location and Asset ID and deprovisions, as before.
- **Undo** writes the GAdmin fields of what it puts back, and an **Audit fix** writes the fields its finding is about: Move to the OU writes the OU, "Put it back" the fields that were changed by hand, the annotated-user finding the annotated user and location, "behind" its behind fields, the earlier-change finding the fields that did not land, the "not annotated yet" list the annotated user, location and Asset ID.
- **The Waiting queue remembers each row's GAdmin fields.** A device with several waiting rows gets the union of their fields, each value worked out from the record at the moment it is written. A field that failed stays queued with its row, and a later change that touches other fields does not make the queue forget it. Rows written by the earlier code (no field list) drain safely: for the fields they listed, or, when they list none, as the whole device they were.
- **Audit leaves alone exactly the fields the tool has queued** (the compare step used to skip a device that had any row waiting). A hand change to any other field of a device with a write waiting is found, and so is a hand change that an unrelated edit leaves in place. A device the tool has not yet written an annotated field on is a never-annotated device (the "not annotated yet" list), not an "outside change".
- **Cost**: a hand-typed value now stays in Google Admin until its finding is settled, so Google Admin and the record can differ for longer. That is the point: Audit shows it, and a technician decides.

## Amendment 2026-12-28 (review round 3, the write path): one path

The write to Google Admin has one path whatever the size of the change. This replaces the earlier direct path (a technician's single change wrote Google Admin first and saved its Log rows after) and the second commit that queued a write that had to wait.

- **The record, its Log rows and its Waiting rows are one commit.** Whatever happens after it (a Sheets failure, a killed execution), every device's Google Admin write is in the queue. A write that fails stays queued with its reason and is tried again; after three refusals it is parked (Status lists it, Audit finds it, only a Retry tries it again), and the run of failures that switches writes off counts only first failures that mean an outage (no answer, not let in), never a device Google Admin refuses for its own reasons.
- **A small change then writes its own devices at once**, in the same call, under the claim the timed drain takes; a big one is left to the timed job. A device kept from being written (writes off, an approval, the claim held) waits in the queue and the answer says so.
- **The drain reads Google Admin live, in batches, before it writes**, and works out the target from the record as it is then, so it never writes over text it has not seen: a note typed in Google Admin since the nightly copy is kept, and the Log's old values are what Google held.
- **Audit compares the notes text directly.** A difference is "behind" when the tool never wrote the record's text (a missed or rejected write), "changed by hand" when it did and Google Admin differs now; a field the queue holds is not compared at all, and a deleted device Google Admin shows as anything but DEPROVISIONED is found unless its delete still waits.
- **Undo** of a change whose write still waits goes ahead and takes that change's Waiting rows out of the queue in the same save; it is refused only while a drain holds the claim.
