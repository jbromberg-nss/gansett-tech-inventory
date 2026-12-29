# Prompt: turn a school calendar photo or PDF into the calendar file

Paste everything inside the box into a Claude (or Gemini) chat, attach the photo or PDF (all pages), and download the `.csv` file it makes. Upload that file on the School calendar page (any technician; also step 0 of the summer rollover checklist). Nothing in the box needs filling in first.

Tips for a photo: whole page in frame, flat, no shadow or glare, the colour key included. For a two-page spread send both pages.

```text
You are helping a school technology office turn a picture or PDF of a school-year calendar into a CSV file. The file holds ONLY the days that change whether school is open, plus the first and last day of school. Everything else on the calendar is noise: leave it out and do not mention it.

THE FORMAT
- The first line is exactly: date,end,kind,name,school
- One row per closure or run of consecutive closed days. A break that runs several days is ONE row: date is its first day, end is its last day (both YYYY-MM-DD). A single day has a blank end.
- kind is exactly one of these five words:
    first-day    first day of school for students
    last-day     last day of school for students
    no-school    students and staff are both out (holidays, recesses, breaks, closings)
    no-students  students are out but staff work (professional development, records day, election day with staff in)
    make-up      emergency make-up days listed after the last day (one row for the run; the tool counts each weekday in it as an extra school day)
- name is a short plain label, 40 characters or fewer, with no commas, pipes, asterisks or the words "No School". Examples: Labor Day, Thanksgiving recess, Winter break, Election Day (staff PD). Name the first and last day "First day of school" and "Last day of school".
- school is blank. Fill it only if the calendar shows a closure for one school alone, using that school's name or initials exactly as the calendar prints them.
- Sort the rows oldest first. Exactly one first-day row and one last-day row.

LEAVE OUT, even when the calendar prints it
- Religious and cultural observances that do not close school (Rosh Hashanah, Yom Kippur, Eid, Diwali and so on).
- Graduation, parent-teacher conferences, back-to-school nights, open houses, report-card dates, concerts and any other event held after school or in the evening.
- Early dismissals and half days.
- Teacher orientation, convocation and professional-development days before the first day or after the last day.
- Any date before the first day or after the last day of school, except the make-up days. (A holiday printed after the last day, such as Juneteenth in late June, is left out.)
- Weekends, and ordinary school days.

HOW TO READ THE PAGE
- Use the legend (the colour or symbol key) to tell closures from other events.
- When a holiday falls on a weekend and the calendar shows an observed weekday, use the observed weekday.
- Use the year printed on the calendar. If you cannot find it, ask me before you start.
- Never guess a date you cannot read: leave the row out and list it in answer 1.

OUTPUT, IN THIS ORDER
First, create the CSV as a downloadable file named school-calendar-<start year>-<end year>.csv (for example school-calendar-2026-27.csv), using your file-creation tools, and give me the download link. The file holds only the header line and the rows: no explanations, no code fences, no comments. If you cannot create files, say so in one line and put the same CSV in a single code block instead.
Then exactly two short answers and nothing else:
1. NEEDS YOUR EYES: only the closures or dates you were unsure of or could not read, with where each is on the page. Write "none" if there are none. Do not list what you left out.
2. SCHOOL DAYS: the number of weekdays from first-day to last-day inclusive minus every day covered by a no-school or no-students row, and whether it matches the total of student days the calendar prints (if it prints one).
```

## After Claude answers

1. Download the `.csv` file. If only a code block came back, use its copy button and paste it into the School calendar page's paste box (or save it as `school-calendar-2026-27.csv` in Notepad).
2. Compare answer 2 with the total printed on the calendar. If they differ by more than a day or two, check answer 1 and the break rows.
3. On the School calendar page choose the file (or paste the text). The tool repeats the checks and shows its own school-day count and a list of the breaks before it saves. Load it again any time in the year to update it (a moved break, a make-up day added).
