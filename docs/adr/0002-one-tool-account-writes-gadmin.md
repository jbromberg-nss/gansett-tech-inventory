---
status: accepted
date: 2026-12-09
---

# One tool account makes every GAdmin change

The web page runs as one Google account, the tool account, which holds a limited GAdmin role (devices, plus whatever reading people and OUs needs). Every GAdmin change the tool makes is made by that account. The other techs need no GAdmin rights of their own to use the tool. The tool's Log names the tech who asked for each change. jbromberg chose this on 2026-12-09.

## Considered options

- **Each tech's own account.** Google's admin audit log would name the tech, but each of the 4 techs would need a GAdmin role that can edit devices, and a tech whose role lapsed would find the page half-working. Rejected.

## Consequences

- Google's admin audit log shows the tool account, not the tech. The tool's Log is the only place that says which tech made a change, so it must record the signed-in tech on every entry.
- The web page must check the signed-in tech against the Management tab's list on every call, not only when the page loads, since anyone in the domain could open the URL.
- The district grants one role to one account, which is easier to approve and to revoke.
