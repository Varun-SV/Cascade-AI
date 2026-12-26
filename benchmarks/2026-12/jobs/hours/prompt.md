We are a roofing company in Warsaw with 14 workers. They clock on and off with their phones, and at the end of the month the office works out the wages by hand from a list, which takes two days and never quite adds up. Please build the part that keeps the hours as one Python 3.12 module, hours.py, with the standard library only and everything in one SQLite file. The labour inspectorate may ask to see it.

So that we can connect it, please keep to these names. Times are Warsaw times, wages are zloty as text like "31.50".

- Hours(db_path, now=None) opens the file. now is a function that returns the current time as an aware datetime, for testing; without it, use the real one.
- add_worker(name, wage) returns an id. wage is what an hour pays.
- start(worker_id) clocks somebody on and returns the id of the entry, stop(worker_id) clocks them off.
- fix(entry_id, start, end, by, why) is for the office, when somebody forgot. start and end are text like "2026-11-03T07:00". What stood there before has to remain visible.
- entry(id) returns a dict with id, worker_id, start, end (as text as above, end is None while somebody is at work), minutes (whole minutes worked, None while at work) and fixed (True when the office has changed it).
- changes(entry_id) returns what was changed, oldest first, as dicts with by, why, start and end, where start and end are what stood there before.
- month(month) returns the wages of a month such as "2026-11" as a list of dicts with worker_id, name, minutes and pay (text such as "1234.50"), by name. An entry belongs to the month in which it begins. From an entry of more than six hours, 30 minutes are taken off for the break. pay is worked out from the minutes of the whole month and rounded to the grosz, half a grosz up.
- export(month, path) writes a CSV file with the header worker,start,end,minutes, one line for each entry of the month, by name and then by start.
- Whatever can't be done raises HoursError, defined in the same module, with a message that a worker understands.

minutes in entry and in the CSV file are without the break taken off. Please also write test_hours.py (unittest) and a short README.md.
