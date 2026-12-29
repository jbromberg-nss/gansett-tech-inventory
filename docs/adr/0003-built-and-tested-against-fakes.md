---
status: accepted
date: 2026-12-09
---

# The tool is built and tested only against fakes of GAdmin, PDQ and Meraki

Every outside system the tool talks to sits behind one interface per system: GAdmin (devices, users, OUs, and whatever usage evidence the tool reads), PDQ and Meraki, and (added 2026-12-09 by T08) IIQ user records, which the tool reads for student number, grade and school. Each interface has two versions:

- a **real** version, a thin layer over the real API;
- a **fake** version that behaves like the real API: the same record shapes, paging, error codes and slow or failed calls, taken from the public docs.

All development, all tests, the local preview and the test copy in Google run on the fakes, loaded with fixtures: F1 drivers as students, F1 team principals and race engineers as staff, and `FX` serials. The fakes keep state, so a move or an annotated-user change made through the web page shows up when the page reads the device again. Only the real copy, which jbromberg sets up, uses the real versions. The real versions refuse `FX` serials, so fixture data can never reach real GAdmin. jbromberg asked for this on 2026-12-09: Claude may never see real student or staff data, so it has to be able to see the whole tool working on fake data.

## Considered options

- **A test OU in real GAdmin with a few spare devices.** Real behaviour, but it puts real accounts and devices in front of Claude, and a bug could move real devices. Kept only for the one-off role test on a spare, which jbromberg runs himself.
- **Fake only the pure logic, call real APIs from the page.** Less to build, but the page and the write paths (the riskiest code) would never run in testing. Rejected.

## Consequences

- Later interfaces follow the same rule: Dell warranty, Drive (reading an imported Sheet or Excel file, sharing a saved export) and the one email the tool sends each have a fake beside the real layer.
- The fakes are real work: a build ticket of their own, and they must be kept true to the real APIs as the tool grows. Where the docs are unclear, the fake follows the cautious reading and the ticket notes the assumption for jbromberg's role test.
- Everything that matters is testable on this PC: audit rules, swaps, undo across techs, rollover.
- A difference between a fake and the real API shows up only in the real copy. The first real run is a read-only one, and jbromberg's role test on a spare checks the write calls.
