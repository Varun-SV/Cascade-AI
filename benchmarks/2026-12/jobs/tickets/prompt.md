We are a small theatre in Vienna with 120 seats: ten rows from A to J with twelve seats each, A1 to J12. We sell through our website and at the box office at the same time, and last month two families stood in front of the same four seats. Please build us the part that sells the tickets as one Python 3.12 module, tickets.py, with the standard library only and everything in one SQLite file.

So that we can connect it, please keep to these names. Times are Vienna times as text like "2026-12-11T20:00", and amounts are euros as text like "24.00".

- BoxOffice(db_path, now=None) opens the file. now is a function that returns the current time as an aware datetime, for testing; without it, use the real one.
- add_show(title, starts, price) returns an id. Every seat costs the same.
- free(show_id) returns the seats that can be had, as a list like ["A1", "A2"], row by row and by number.
- hold(show_id, seats, name) keeps seats for ten minutes while somebody pays, and returns an id. It is all of the seats or none.
- buy(hold_id, paid) turns that into an order when paid is what the seats cost together, and returns the id of the order.
- order(id) returns a dict with id, show_id, seats (a list as above), name, total and status, which is sold or refunded.
- refund(order_id) takes an order back, until 24 hours before the show begins. Its seats are on sale again.
- cancel_show(show_id) is for a show that does not take place: all of its orders are refunded.
- sales(show_id) returns a dict with seats (how many are sold) and income (without what was refunded).
- Whatever can't be done raises TicketError, defined in the same module, with a message for the person who is buying.

Please also write test_tickets.py (unittest) and a short README.md.
