# School calendar file format

One CSV file describes one school year for the district. Claude makes it from a photo or PDF of the district's calendar page (see [school-calendar-prompt.md](school-calendar-prompt.md)). The tool reads it on the School calendar page, which is also step 0 of the summer rollover checklist (ADR-0005 rule 92). Any technician can load it or skip the step, and it can be loaded again at any time of the year to update it. It is kept in its own `Calendar` tab of the master record.

## The file

Plain text, UTF-8, comma-separated, one header line, exactly these five columns in this order:

```
date,end,kind,name,school
```

| Column | Holds |
|---|---|
| `date` | The day, `YYYY-MM-DD`. For a break, its first day. |
| `end` | The last day of a break, `YYYY-MM-DD`, inclusive. Blank for a single day. |
| `kind` | Exactly one of the five words below. |
| `name` | A short plain label, up to 40 characters, no commas, pipes or asterisks, without "No School" ("Thanksgiving recess"). |
| `school` | Blank when the row applies to every school. Otherwise one school code (for example `NHS`) when the calendar shows something for one school only. |

### The five kinds

| `kind` | Means | Counts as a school day? |
|---|---|---|
| `first-day` | First day of school for students | yes |
| `last-day` | Last day of school for students | yes |
| `no-school` | Students and staff are both out (holidays, recesses, breaks, closings) | no |
| `no-students` | Students are out, staff work (professional development, records day, election day with staff in) | no |
| `make-up` | Extra school days after the last day, as the schedule allows (the district's emergency make-up days, or days added later). One row may cover a run of days | yes, each weekday in it |

The loader also accepts the kinds `note` and `early-dismissal` (older files and other AI tools write them), skips those rows and says how many it skipped. Neither changes any count: an early dismissal is a school day.

## What the file does not list

Only closures and the first and last day belong in the file. The prompt tells the AI to leave out:

- Observances that do not close school (Rosh Hashanah, Yom Kippur, Eid), graduation, parent-teacher conferences, back-to-school nights and anything else after school or in the evening.
- Early dismissals and half days.
- Teacher orientation and professional-development days before the first day or after the last day.
- Any date outside first day to last day, except the `make-up` row (a holiday after the last day, such as Juneteenth, is left out).
- Saturdays and Sundays, ordinary school days, and the summer.

## Rules the tool checks when it loads the file

1. The header is exactly `date,end,kind,name,school`.
2. Every date is a real date; `end` is not before `date`; rows are oldest first.
3. `kind` is one of the five words; `school` is blank or a school code the tool knows.
4. Exactly one `first-day` and one `last-day` for the district (or per school when a row has a school code, which then overrides the district's row for that school); `first-day` is before `last-day`, and they are less than 13 months apart.
5. Warnings (the file still loads after a technician reads them): a break that falls only on a weekend; a `make-up` row that falls only on a weekend (it adds no day), more than 45 days after `last-day` (check the date) or on or before `last-day` (it counts, and wins over a closure on that day); rows outside first day to last day other than `make-up` (ignored); two rows on the same day; a day outside `first-day` to `last-day`; fewer than 150 school days; more than 190.

## How the page takes it

The School calendar page has a file chooser (a `.csv` or `.txt` file, read in the browser) and a paste box. The reader is forgiving: it looks for the header line, ignores anything before it, and stops at the first blank line, code-fence line or line that is not a row. So a whole copied Claude answer still loads (the three answers underneath are ignored). Anything it cannot read is listed in the preview before Save.

## What the tool works out from it

- **School days** = every weekday from `first-day` to `last-day` that no `no-school` or `no-students` row covers. The page shows the total on loading so it can be compared with the total printed on the calendar (most districts print "180 days" or similar). That total does not include the `make-up` weekdays after `last-day`: the page shows them beside it ("plus 3 make-up days after the last day"), and they count as school days for the Audit.
- **The last school day** is `last-day`, or the last `make-up` weekday after it. **The quiet window** (no usage findings in the Audit) = the summer, from the day after the last school day to the day before the next `first-day`. Until next year's calendar is loaded the end of the quiet window is the District setting (1 September by default).
- **Extra days at the end of the year.** The tool does not guess snow days. When the schedule allows extra days at the end of the year, a technician adds one `make-up` row for the run and loads the calendar again (any time of the year, from the School calendar page): each weekday in it counts as a school day, and the summer starts after the last of them. To drop the extra days, load the file again without the row. The district's own reserved emergency days, as the printed calendar lists them, are a `make-up` row too and count the same way.
- **"Weekdays" in the Audit** (idle, off the network, quiet after an assign, never signed in) become school days when a calendar covers the dates.

## Snow days

The tool does not assume snow days and the file has no kind for them: a snow day stays a school day in the counts, and the days made up at the end of the year are `make-up` rows (see above). A Calendar tab written before 2026-12-22 may still hold `snow-day` and `open` rows that the tool then wrote itself; they are ignored, and loading that school year again replaces them.

## Samples

- [`fixtures/school-calendar-2026-27.csv`](../fixtures/school-calendar-2026-27.csv): the real 2026–27 calendar, as Claude read it from the district's printed page (public data). 180 school days, matching the printed total, plus the three reserved make-up days (22 to 24 June) after the last day; per month: Sep 20, Oct 21, Nov 16, Dec 16, Jan 19, Feb 15, Mar 22, Apr 17, May 20, Jun 14. With the make-up row its last school day is 24 June and the quiet window starts 25 June; without it, 19 June. The tests for the loader use it, and also the two files the prompt produced on 2026-12-22 (`fixtures/school-calendar-2026-27.ai-run-*.csv`): same rows and dates, the names differ only in capitals, and one file has Windows line endings (CRLF), which the loader must accept. It is what the prompt should produce from the district's printed page: Claude and Gemini both read that page correctly, and the extra rows they wrote (observances, graduation, Juneteenth after the last day, one row per make-up day) are what the prompt now leaves out.

- [`fixtures/school-calendar.sample.csv`](../fixtures/school-calendar.sample.csv): a made-up year with 177 school days (rows for one school are not counted in the district total), plus two make-up days after the last day, that uses every kind: `make-up`, `no-students`, and a row with a school code.
