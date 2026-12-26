Our primary school library has about 900 books and 240 children. Two parents run it during the breaks from one laptop, and we want to give up the paper cards. Please build the part that keeps the loans as one Python 3.12 module, library.py, with the standard library only and everything in one SQLite file. The parents change every few weeks and are not technical, so it has to cope with their slips.

So that we can connect the screen to it, please keep to these names:

- Library(db_path, today=None) opens the file. today is a function that returns a date, for testing; without it, use the real one.
- add_book(title, author, copies=1) and add_child(name, school_class) return an id.
- lend(book_id, child_id) lends one copy for 21 days and returns the id of the loan. A child can have three books at a time.
- give_back(loan_id) takes it back.
- renew(loan_id) gives 21 days from today. That works twice for a loan, and not when another child is waiting for the book.
- reserve(book_id, child_id) puts a child on the waiting list of a book that has no copy left. When a copy comes back, it is kept for the child who has waited longest.
- loan(id) returns a dict with id, book_id, child_id, lent, due, returned (dates as text like 2026-11-30, returned is None until then) and renewed (how many times).
- overdue() returns the loans that are late as such dicts, the one that is late the longest first.
- book(id) returns a dict with id, title, author, copies, available (how many can be lent to anybody right now) and waiting (the ids of the children who wait, the longest first).
- remove_child(child_id) takes out a child who leaves the school.
- Whatever can't be done raises LibraryError, defined in the same module, with a message that a parent understands.

Please also write test_library.py (unittest) and a short README.md.
