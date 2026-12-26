We are a housing co-operative in Helsinki with 38 flats. Between the yearly meetings we decide things by a written vote, so far with paper slips in a box in the laundry room. We want to do that on our website now and need the part that keeps the votes, as one Python 3.12 module, votes.py, with the standard library only and everything in one SQLite file. Some of these votes are about a lot of money and end up with a lawyer, so the result must be beyond doubt.

So that we can connect it, please keep to these names. Times are Helsinki times as text like "2026-12-01T18:00".

- Council(db_path, now=None) opens the file. now is a function that returns the current time as an aware datetime, for testing; without it, use the real one.
- add_member(name, shares) returns an id. A vote counts as many times as the member has shares.
- open_motion(text, closes) puts something to the vote and returns an id. closes is when the vote ends.
- vote(motion_id, member_id, choice) with "yes", "no" or "abstain". Until the vote ends, members can change their mind, and the last one counts.
- result(motion_id) returns a dict with yes, no and abstain (in shares), turnout (the share of all shares that took part, in percent with one decimal, as text like "52.5") and decision: "accepted" when more shares said yes than no, otherwise "rejected", but "invalid" when less than half of all shares took part. While the vote is going on, decision is "open", and yes, no and abstain are None, so that nobody is swayed.
- who_voted(motion_id) returns the names of those who took part, in alphabetical order. The vote is secret: the module has no function that tells how somebody voted.
- withdraw(motion_id) takes a motion back before its vote ends. Its decision is "withdrawn".
- Whatever can't be done raises VoteError, defined in the same module, with a message that a member understands.

Please also write test_votes.py (unittest) and a short README.md.
